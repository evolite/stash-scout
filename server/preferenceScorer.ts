import { strict as assert } from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { AppConfig } from "./config.js";
import { isLocalStashConfigured, isWhisparrConfigured } from "./config.js";
import type { LocalStashClient } from "./localStashClient.js";
import { AUTO_TAG_LABEL, SKIP_TAG_LABEL, type WhisparrClient, type WhisparrScene } from "./whisparrClient.js";
import type { Scene, ScenePreference, ScoreFactor, ScoreFactorKind } from "../shared/types.js";
import type { TagCategories } from "./tagCategories.js";

/**
 * Predicts how likely a scene is to be added rather than skipped, as a 0-100 score.
 *
 * Two levels, both readable:
 * 1. Every studio, performer and tag gets a smoothed add rate against the user's base rate (log-odds),
 *    so a 2-add, 0-skip tag says almost nothing until more decisions back it up.
 * 2. A scene's tags are grouped by StashDB tag category (studio and performers are groups of their own)
 *    into one score per group, and a logistic regression learns how much each group matters, never
 *    negatively. Related tags in one category then count once, not three times over.
 * Sex acts, finishers and shot types are ignored: nearly every scene has them.
 * The result is Platt-calibrated on held-out folds: 80 ≈ "about 80% of scenes like this get added"
 * (classes weighted equally, 50 = no lean). Tags about the file rather than the scene are ignored.
 */

export interface Feature {
  k: string;
  n: string;
  /** "studio", "performers", or the tag's StashDB category ("Other" when unknown). */
  g: string;
}

interface Example {
  feats: { k: string; g: string }[];
  y: 0 | 1;
  /** Local Stash rating (0-100) of a kept scene; adds only. */
  rating?: number;
}

/** Lowercased tag name or alias -> StashDB category name. */
export type CategoryMap = ReadonlyMap<string, string>;

const MIN_PER_LABEL = 20;
const MIN_FEATURE_COUNT = 2;
/** Pseudo-decisions at the base rate blended into every feature's counts. */
const SMOOTHING = 5;
const FOLDS = 5;
const LEVEL2_ITERATIONS = 400;
const LEVEL2_STEP = 0.5;
const LEVEL2_L2 = 0.01;
const SEED = 1;
const MAX_REASONS = 3;
const RATINGS_TTL_MS = 10 * 60_000;

const round2 = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * 100) / 100);

/**
 * Categories that don't tell scenes apart: how it was filmed, and the sex acts and finishers that
 * nearly every scene has. Dropping Acts and Finishers left held-out AUC unchanged (0.872 vs 0.873).
 */
const IGNORED_CATEGORIES = new Set(["Shot Type", "Acts", "Finishers"]);
/** Tags describing the file or its release, not what happens in the scene. */
const TECHNICAL_MISC = /available$|\bfps$|professional production|^exclusive$|redistribution|remaster|^missing|members only|^award|subtitles/i;

function tagFeature(name: string, categories: CategoryMap): Feature | null {
  const g = categories.get(name.toLowerCase());
  if (g !== undefined && IGNORED_CATEGORIES.has(g)) return null;
  if ((g === "Misc" || g === undefined) && TECHNICAL_MISC.test(name)) return null;
  return { k: `t:${name.toLowerCase()}`, n: name, g: g ?? "Other" };
}

export function movieFeatures(m: WhisparrScene, categories: CategoryMap): Feature[] {
  const out: Feature[] = [];
  if (m.studioForeignId) out.push({ k: `s:${m.studioForeignId}`, n: m.studioTitle ?? m.studioForeignId, g: "studio" });
  (m.performerForeignIds ?? []).forEach((id, i) => out.push({ k: `p:${id}`, n: m.performerNames?.[i] ?? id, g: "performers" }));
  for (const t of m.genres ?? []) {
    const f = tagFeature(t, categories);
    if (f) out.push(f);
  }
  return out;
}

export function sceneFeatures(s: Pick<Scene, "studio" | "performers" | "tags">, categories: CategoryMap): Feature[] {
  const out: Feature[] = [];
  if (s.studio) out.push({ k: `s:${s.studio.id}`, n: s.studio.name, g: "studio" });
  for (const p of s.performers) out.push({ k: `p:${p.performer.id}`, n: p.performer.name, g: "performers" });
  for (const t of s.tags) {
    const f = tagFeature(t.name, categories);
    if (f) out.push(f);
  }
  return out;
}

/**
 * 0 = skipped, 1 = the user's own add, null = not a decision worth learning from.
 * An auto-add the user later unmonitored is a skip: the most useful correction the model can get.
 * Any other entry that is unmonitored with no file was added and later removed, so it's a skip too.
 */
export function labelMovie(m: Pick<WhisparrScene, "tags" | "monitored" | "hasFile">, skipTag: number | null, autoTag: number | null): 0 | 1 | null {
  const tags = m.tags ?? [];
  if (skipTag !== null && tags.includes(skipTag)) return 0;
  if (autoTag !== null && tags.includes(autoTag)) return m.monitored || m.hasFile ? null : 0;
  return m.monitored || m.hasFile ? 1 : 0;
}

/** An add the user later removed: what `labelMovie` calls a skip without either scout tag. */
export function isRemovedAdd(m: Pick<WhisparrScene, "tags" | "monitored" | "hasFile">, skipTag: number | null, autoTag: number | null): boolean {
  const tags = m.tags ?? [];
  return !m.monitored && !m.hasFile && !(skipTag !== null && tags.includes(skipTag)) && !(autoTag !== null && tags.includes(autoTag));
}

/** Rank of each value among all of them, 1-based, ties sharing their average rank. */
function ranks(values: number[]): number[] {
  const order = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j < order.length && order[j].v === order[i].v) j++;
    for (let k = i; k < j; k++) out[order[k].i] = (i + j + 1) / 2;
    i = j;
  }
  return out;
}

/**
 * Ratings only exist on kept scenes and run high, so each one is read against the user's other
 * ratings: the lowest-rated add weighs 0.5, the highest 1.5. Unrated adds and skips weigh 1.
 */
export function ratingWeights(rows: Example[]): number[] {
  const rated = rows.flatMap((r, i) => (r.y === 1 && r.rating !== undefined ? [i] : []));
  const w = rows.map(() => 1);
  if (rated.length < 2) return w;
  const rk = ranks(rated.map((i) => rows[i].rating!));
  rated.forEach((i, j) => (w[i] = 0.5 + (rk[j] - 1) / (rated.length - 1)));
  return w;
}

export function spearman(xs: number[], ys: number[]): number {
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = xs.length;
  const mean = (n + 1) / 2;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i] - mean) * (ry[i] - mean);
    dx += (rx[i] - mean) ** 2;
    dy += (ry[i] - mean) ** 2;
  }
  return dx && dy ? num / Math.sqrt(dx * dy) : 0;
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z))));

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(arr: T[], rand: () => number): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

interface Level2 {
  /** Smoothed log-odds of each feature against the base rate. */
  w: Map<string, number>;
  /** How much each group's score counts; never negative. */
  beta: Map<string, number>;
  b: number;
}

function smoothedWeights(rows: Example[], rowWeight: number[]): Map<string, number> {
  let addMass = 0, total = 0;
  const counts = new Map<string, { n: number; a: number; s: number }>();
  rows.forEach((r, i) => {
    const wt = rowWeight[i];
    total += wt;
    if (r.y === 1) addMass += wt;
    for (const k of new Set(r.feats.map((f) => f.k))) {
      const c = counts.get(k) ?? { n: 0, a: 0, s: 0 };
      c.n++;
      if (r.y === 1) c.a += wt;
      else c.s += wt;
      counts.set(k, c);
    }
  });
  const p = addMass / total;
  const base = Math.log(p / (1 - p));
  const w = new Map<string, number>();
  for (const [k, c] of counts) {
    if (c.n >= MIN_FEATURE_COUNT) w.set(k, Math.log((c.a + SMOOTHING * p) / (c.s + SMOOTHING * (1 - p))) - base);
  }
  return w;
}

/** Each feature's part of its group's score: weight / sqrt(features in that group), so groups with many tags don't swamp the rest. */
function contributions(w: Map<string, number>, feats: { k: string; g: string }[]): { k: string; g: string; v: number }[] {
  const seen = new Set<string>();
  const known = feats.filter((f) => w.has(f.k) && !seen.has(f.k) && seen.add(f.k));
  const perGroup = new Map<string, number>();
  for (const f of known) perGroup.set(f.g, (perGroup.get(f.g) ?? 0) + 1);
  return known.map((f) => ({ k: f.k, g: f.g, v: w.get(f.k)! / Math.sqrt(perGroup.get(f.g)!) }));
}

function groupScores(w: Map<string, number>, feats: { k: string; g: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const c of contributions(w, feats)) out.set(c.g, (out.get(c.g) ?? 0) + c.v);
  return out;
}

function logitOf(m: Level2, feats: { k: string; g: string }[]): number {
  let z = m.b;
  for (const [g, v] of groupScores(m.w, feats)) z += (m.beta.get(g) ?? 0) * v;
  return z;
}

/** Class-balanced logistic regression over group scores, projected gradient descent keeping every weight >= 0. */
function fitGroupWeights(xs: Map<string, number>[], ys: (0 | 1)[], rowWeight: number[]): { beta: Map<string, number>; b: number } {
  const groups = [...new Set(xs.flatMap((x) => [...x.keys()]))];
  const beta = new Map(groups.map((g) => [g, 0.3]));
  let b = 0;
  const mass = [0, 0];
  ys.forEach((y, i) => (mass[y] += rowWeight[i]));
  const total = mass[0] + mass[1];
  const classWeight = [total / (2 * mass[0]), total / (2 * mass[1])];
  for (let it = 0; it < LEVEL2_ITERATIONS; it++) {
    const grad = new Map(groups.map((g) => [g, 0]));
    let gb = 0;
    xs.forEach((x, i) => {
      let z = b;
      for (const [g, v] of x) z += beta.get(g)! * v;
      const err = (sigmoid(z) - ys[i]) * classWeight[ys[i]] * rowWeight[i];
      gb += err;
      for (const [g, v] of x) grad.set(g, grad.get(g)! + err * v);
    });
    b -= (LEVEL2_STEP * gb) / xs.length;
    for (const g of groups) beta.set(g, Math.max(0, beta.get(g)! - LEVEL2_STEP * (grad.get(g)! / xs.length + LEVEL2_L2 * beta.get(g)!)));
  }
  return { beta, b };
}

/**
 * The group weights are fit on out-of-fold group scores: scored with feature weights that already
 * counted the row's own decision, every group would look more telling than it is.
 */
function fitLevels(rows: Example[]): Level2 {
  const rowWeight = ratingWeights(rows);
  const order = shuffle(rows.map((_, i) => i), rng(SEED));
  const fold = new Array<number>(rows.length);
  order.forEach((i, j) => (fold[i] = j % FOLDS));
  const xs = new Array<Map<string, number>>(rows.length);
  for (let f = 0; f < FOLDS; f++) {
    const inner = rows.flatMap((r, i) => (fold[i] !== f ? [i] : []));
    const w = smoothedWeights(inner.map((i) => rows[i]), inner.map((i) => rowWeight[i]));
    rows.forEach((r, i) => {
      if (fold[i] === f) xs[i] = groupScores(w, r.feats);
    });
  }
  const { beta, b } = fitGroupWeights(xs, rows.map((r) => r.y), rowWeight);
  return { w: smoothedWeights(rows, rowWeight), beta, b };
}

/** Fits P = sigmoid(a*x + c) on held-out logits, classes weighted equally (Newton's method). */
function fitPlatt(points: { x: number; y: 0 | 1 }[]): { a: number; c: number } {
  const adds = points.filter((p) => p.y === 1).length;
  const weight = { 1: points.length / (2 * adds), 0: points.length / (2 * (points.length - adds)) };
  let a = 1;
  let c = 0;
  for (let iter = 0; iter < 50; iter++) {
    let ga = 0, gc = 0, haa = 1e-6, hac = 0, hcc = 1e-6;
    for (const { x, y } of points) {
      const p = sigmoid(a * x + c);
      const wt = weight[y];
      const d = (p - y) * wt;
      const h = p * (1 - p) * wt;
      ga += d * x;
      gc += d;
      haa += h * x * x;
      hac += h * x;
      hcc += h;
    }
    const det = haa * hcc - hac * hac;
    if (Math.abs(det) < 1e-12) break;
    const da = (hcc * ga - hac * gc) / det;
    const dc = (haa * gc - hac * ga) / det;
    a -= da;
    c -= dc;
    if (Math.abs(da) + Math.abs(dc) < 1e-9) break;
  }
  return { a, c };
}

export function auc(points: { s: number; y: 0 | 1 }[]): number {
  const sorted = [...points].sort((p, q) => p.s - q.s);
  let rankSum = 0;
  for (let i = 0; i < sorted.length; ) {
    let j = i;
    while (j < sorted.length && sorted[j].s === sorted[i].s) j++;
    const avgRank = (i + j + 1) / 2;
    for (let k = i; k < j; k++) if (sorted[k].y === 1) rankSum += avgRank;
    i = j;
  }
  const pos = points.filter((p) => p.y === 1).length;
  const neg = points.length - pos;
  return (rankSum - (pos * (pos + 1)) / 2) / (pos * neg);
}

export interface ThresholdRow {
  t: number;
  /** Of held-out scenes scoring >= t, the share that were adds (classes weighted equally). */
  precision: number;
  /** Share of held-out adds scoring >= t. */
  recall: number;
}

export interface TrainedModel extends Level2 {
  platt: { a: number; c: number };
  auc: number;
  adds: number;
  skips: number;
  thresholds: ThresholdRow[];
  /** Adds and skips per feature, for explaining a score. */
  evidence: Map<string, [adds: number, skips: number]>;
  /** Held-out rank correlation of score with rating, among rated adds; absent with too few. */
  ratingCorrelation?: number;
}

const MIN_RATED_FOR_CORRELATION = 20;

export const GATE_MIN_AUC = 0.75;

function thresholdTable(points: { s: number; y: 0 | 1 }[]): ThresholdRow[] {
  const adds = points.filter((p) => p.y === 1).length;
  const skips = points.length - adds;
  const rows: ThresholdRow[] = [];
  for (let t = 50; t <= 95; t += 5) {
    const passAdds = points.filter((p) => p.y === 1 && p.s >= t).length / adds;
    const passSkips = points.filter((p) => p.y === 0 && p.s >= t).length / skips;
    rows.push({ t, precision: passAdds + passSkips > 0 ? passAdds / (passAdds + passSkips) : 1, recall: passAdds });
  }
  return rows;
}

/** Stratified k-fold: held-out predictions calibrate the final model and measure its AUC. */
export function train(rows: Example[]): TrainedModel | null {
  const adds = rows.filter((r) => r.y === 1);
  const skips = rows.filter((r) => r.y === 0);
  if (adds.length < MIN_PER_LABEL || skips.length < MIN_PER_LABEL) return null;
  const rand = rng(SEED);
  const pos = shuffle(adds, rand);
  const neg = shuffle(skips, rand);
  const heldOut: { x: number; y: 0 | 1 }[] = [];
  const ratedHeldOut: { x: number; rating: number }[] = [];
  for (let f = 0; f < FOLDS; f++) {
    const test = [...pos.filter((_, i) => i % FOLDS === f), ...neg.filter((_, i) => i % FOLDS === f)];
    const trainRows = [...pos.filter((_, i) => i % FOLDS !== f), ...neg.filter((_, i) => i % FOLDS !== f)];
    const m = fitLevels(trainRows);
    for (const r of test) {
      const x = logitOf(m, r.feats);
      heldOut.push({ x, y: r.y });
      if (r.y === 1 && r.rating !== undefined) ratedHeldOut.push({ x, rating: r.rating });
    }
  }
  const platt = fitPlatt(heldOut);
  const model = fitLevels(rows);
  const evidence = new Map<string, [number, number]>();
  for (const r of rows) {
    for (const k of new Set(r.feats.map((f) => f.k))) {
      if (!model.w.has(k)) continue;
      const e = evidence.get(k) ?? [0, 0];
      e[r.y === 1 ? 0 : 1]++;
      evidence.set(k, e);
    }
  }
  return {
    ...model,
    evidence,
    platt,
    auc: auc(heldOut.map((p) => ({ s: p.x, y: p.y }))),
    adds: adds.length,
    skips: skips.length,
    thresholds: thresholdTable(heldOut.map((p) => ({ s: Math.round(100 * sigmoid(platt.a * p.x + platt.c)), y: p.y }))),
    ratingCorrelation:
      ratedHeldOut.length >= MIN_RATED_FOR_CORRELATION
        ? spearman(ratedHeldOut.map((p) => p.x), ratedHeldOut.map((p) => p.rating))
        : undefined,
  };
}

const KIND: Record<string, ScoreFactorKind> = { s: "studio", p: "performer", t: "tag" };
const GROUP_LABEL: Record<string, string> = { studio: "Studio", performers: "Performers" };
const SHAPLEY_PERMUTATIONS = 200;

/**
 * Splits (score - baseline) between the parts so the shares add up: each part's average effect
 * when added in a random order (sampled Shapley values, seeded so a score always explains the same
 * way). Taking one part out at a time understates every one of them when many agree.
 */
function shapley(parts: number[], prob: (sum: number) => number): number[] {
  const out = new Array<number>(parts.length).fill(0);
  const rand = rng(SEED);
  const order = parts.map((_, i) => i);
  let perm = order;
  for (let s = 0; s < SHAPLEY_PERMUTATIONS; s++) {
    // Each random order is followed by its reverse, which cancels much of the sampling noise.
    perm = s % 2 === 0 ? shuffle(order, rand) : [...perm].reverse();
    let sum = 0;
    let prev = prob(0);
    for (const i of perm) {
      sum += parts[i];
      const next = prob(sum);
      out[i] += next - prev;
      prev = next;
    }
  }
  return out.map((v) => v / SHAPLEY_PERMUTATIONS);
}

export function scoreFeatures(model: TrainedModel, features: Feature[]): ScenePreference | null {
  const byKey = new Map(features.map((f) => [f.k, f]));
  const parts = contributions(model.w, features).map((c) => ({ ...c, v: c.v * (model.beta.get(c.g) ?? 0) }));
  if (parts.length === 0) return null;
  const prob = (sum: number) => sigmoid(model.platt.a * (model.b + sum) + model.platt.c);
  const p = prob(parts.reduce((a, c) => a + c.v, 0));
  const score = Math.round(100 * p);
  // Explain what moved the score away from where a scene with no signal would land (not from 50).
  const baseline = prob(0);
  const shares = shapley(parts.map((c) => c.v), prob);
  const groups = new Map<string, { name: string; share: number; factors: ScoreFactor[] }>();
  parts.forEach((c, i) => {
    const [adds, skips] = model.evidence.get(c.k) ?? [0, 0];
    const grp = groups.get(c.g) ?? { name: GROUP_LABEL[c.g] ?? c.g, share: 0, factors: [] };
    grp.share += shares[i];
    grp.factors.push({ kind: KIND[c.k[0]], name: byKey.get(c.k)!.n, points: Math.round(100 * shares[i]), adds, skips });
    groups.set(c.g, grp);
  });
  const byEffect = (a: { points: number }, b: { points: number }) => Math.abs(b.points) - Math.abs(a.points);
  const sign = p >= baseline ? 1 : -1;
  const reasons = parts
    .map((c, i) => ({ n: byKey.get(c.k)!.n, s: shares[i] * sign }))
    .filter((r) => r.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, MAX_REASONS)
    .map((r) => r.n);
  return {
    score,
    reasons,
    baseline: Math.round(100 * baseline),
    overall: { adds: model.adds, skips: model.skips },
    groups: [...groups.values()]
      .map((g) => ({ name: g.name, points: Math.round(100 * g.share), factors: g.factors.sort(byEffect) }))
      .sort(byEffect),
    unknown: features.filter((f) => !model.w.has(f.k)).map((f) => ({ kind: KIND[f.k[0]], name: f.n })),
  };
}

export interface PreferenceStatus {
  enabled: boolean;
  state: "off" | "training" | "ready" | "not-enough-data" | "unavailable";
  adds: number;
  skips: number;
  /** Of the skips, adds the user later removed. */
  removed: number;
  /** Of the adds, ones with a local Stash rating. */
  rated: number;
  auc?: number;
  ratingCorrelation?: number;
  thresholds?: ThresholdRow[];
  autoAddMinScore: number | null;
  sortPages: boolean;
  error?: string;
}

export class PreferenceScorer {
  private model: TrainedModel | null = null;
  private trainedOn = "";
  private wanted = "";
  private training: Promise<void> | null = null;
  private worker?: Worker;
  private counts = { adds: 0, skips: 0, removed: 0, rated: 0 };
  private error?: string;
  private ratings: { at: number; map: Map<string, number> } | null = null;
  private ratingsLoading: Promise<void> | null = null;
  private categories: CategoryMap = new Map();

  constructor(
    private readonly cfg: AppConfig,
    private readonly whisparr: WhisparrClient,
    private readonly localStash: LocalStashClient,
    private readonly tagCategories: TagCategories,
  ) {}

  /** Local Stash ratings by StashDB scene id. Served stale while a refetch runs; empty when unavailable. */
  private async currentRatings(): Promise<Map<string, number>> {
    if (!isLocalStashConfigured(this.cfg)) return new Map();
    const stale = !this.ratings || Date.now() - this.ratings.at > RATINGS_TTL_MS;
    if (stale && !this.ratingsLoading) {
      this.ratingsLoading = this.localStash
        .getRatings()
        .then((map) => void (this.ratings = { at: Date.now(), map }))
        .catch((err: Error) => {
          console.warn("preference scorer: could not read local Stash ratings:", err.message);
          this.ratings = { at: Date.now(), map: this.ratings?.map ?? new Map() };
        })
        .finally(() => (this.ratingsLoading = null));
    }
    if (!this.ratings && this.ratingsLoading) await this.ratingsLoading;
    return this.ratings?.map ?? new Map();
  }

  /** Retrains only when the decisions in Whisparr changed (skip, undo, add, unmonitor, auto-add). */
  private async refresh(): Promise<void> {
    if (!this.cfg.preferenceScoring || !isWhisparrConfigured(this.cfg)) return;
    try {
      const [movies, skipTag, autoTag, ratings, categories] = await Promise.all([
        this.whisparr.getMovies(),
        this.whisparr.findTagId(SKIP_TAG_LABEL),
        this.whisparr.findTagId(AUTO_TAG_LABEL),
        this.currentRatings(),
        this.tagCategories.current(),
      ]);
      this.categories = categories;
      const rows: Example[] = [];
      const signature: string[] = [`categories:${this.tagCategories.version}`];
      let removed = 0;
      for (const m of movies) {
        const y = labelMovie(m, skipTag, autoTag);
        if (y === null) continue;
        if (y === 0 && isRemovedAdd(m, skipTag, autoTag)) removed++;
        const id = m.stashId ?? m.foreignId;
        const rating = y === 1 && id ? ratings.get(id) : undefined;
        rows.push({ feats: movieFeatures(m, categories).map(({ k, g }) => ({ k, g })), y, rating });
        signature.push(`${m.id}:${y}:${rating ?? ""}`);
      }
      this.error = undefined;
      this.wanted = signature.join(",");
      if (this.wanted !== this.trainedOn && !this.training) this.training = this.trainLoop(rows, removed);
      // Only the very first model is waited for; after that the current one keeps scoring.
      if (!this.model && this.training) await this.training;
    } catch (err) {
      this.error = (err as Error).message;
    }
  }

  private async trainLoop(rows: Example[], removed: number): Promise<void> {
    try {
      const key = this.wanted;
      const model = await this.trainOffThread(rows);
      this.model = model;
      this.trainedOn = key;
      this.counts = {
        adds: rows.filter((r) => r.y === 1).length,
        skips: rows.filter((r) => r.y === 0).length,
        removed,
        rated: rows.filter((r) => r.rating !== undefined).length,
      };
    } catch (err) {
      this.error = (err as Error).message;
    } finally {
      this.training = null;
    }
  }

  private trainOffThread(rows: Example[]): Promise<TrainedModel | null> {
    try {
      const self = fileURLToPath(import.meta.url);
      this.worker ??= new Worker(path.join(path.dirname(self), `preferenceTrainer${path.extname(self)}`));
      this.worker.unref();
    } catch {
      return Promise.resolve(train(rows));
    }
    const worker = this.worker;
    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        worker.off("message", onMessage);
        this.worker = undefined;
        console.warn("preference scorer: worker failed, training on the main thread:", err.message);
        try {
          resolve(train(rows));
        } catch (e) {
          reject(e);
        }
      };
      const onMessage = (model: TrainedModel | null) => {
        worker.off("error", onError);
        resolve(model);
      };
      worker.once("message", onMessage);
      worker.once("error", onError);
      worker.postMessage(rows);
    });
  }

  async status(): Promise<PreferenceStatus> {
    const enabled = !!this.cfg.preferenceScoring;
    const autoAddMinScore = this.cfg.autoAddMinScore ?? null;
    const sortPages = !!this.cfg.preferenceSortPages;
    if (!enabled) return { enabled, state: "off", ...this.counts, autoAddMinScore, sortPages };
    if (!isWhisparrConfigured(this.cfg)) return { enabled, state: "unavailable", adds: 0, skips: 0, removed: 0, rated: 0, autoAddMinScore, sortPages, error: "Whisparr is not configured" };
    await this.refresh();
    if (this.error && !this.model) return { enabled, state: "unavailable", ...this.counts, autoAddMinScore, sortPages, error: this.error };
    if (!this.model) return { enabled, state: this.training ? "training" : "not-enough-data", ...this.counts, autoAddMinScore, sortPages };
    return { enabled, state: "ready", ...this.counts, auc: Math.round(this.model.auc * 100) / 100, ratingCorrelation: round2(this.model.ratingCorrelation), thresholds: this.model.thresholds, autoAddMinScore, sortPages };
  }

  /** Why the auto-add gate can't be used right now, or null when it can. */
  async gateUnavailableReason(): Promise<string | null> {
    if (this.cfg.autoAddMinScore == null) return "no threshold set";
    const st = await this.status();
    if (st.state !== "ready") return `preference scorer is ${st.state}`;
    if ((st.auc ?? 0) < GATE_MIN_AUC) return `model AUC ${st.auc?.toFixed(2)} < ${GATE_MIN_AUC}`;
    return null;
  }

  /** Score for one scene with the current model; null without a model or known features. */
  async score(scene: Pick<Scene, "studio" | "performers" | "tags">): Promise<ScenePreference | null> {
    await this.refresh();
    return this.model ? scoreFeatures(this.model, sceneFeatures(scene, this.categories)) : null;
  }

  /** Returns copies with `preference` set; never mutates scenes held in feed caches. */
  async annotate<T extends { scenes: Scene[] }>(result: T): Promise<T> {
    if (!this.cfg.preferenceScoring) return result;
    await this.refresh();
    const model = this.model;
    if (!model) return result;
    const scenes = result.scenes.map((s) => {
      const preference = scoreFeatures(model, sceneFeatures(s, this.categories));
      return preference ? { ...s, preference } : s;
    });
    if (this.cfg.preferenceSortPages) {
      scenes.sort((a, b) => (b.preference?.score ?? -1) - (a.preference?.score ?? -1));
    }
    return { ...result, scenes };
  }
}

function demo(): void {
  const groupOf = (k: string) => (k.startsWith("p:") ? "performers" : k.startsWith("s:") ? "studio" : k.startsWith("t:rel") ? "Relations" : "Themes");
  const ex = (keys: string[], y: 0 | 1, rating?: number): Example => ({ feats: keys.map((k) => ({ k, g: groupOf(k) })), y, rating });
  const rows: Example[] = [];
  // Real decisions are noisy; perfectly separable data would make the calibration infinitely steep.
  for (let i = 0; i < 70; i++) {
    const flip = i % 7 === 0;
    rows.push(ex(["t:liked", "t:common", `p:a${i % 5}`], flip ? 0 : 1));
    rows.push(ex(["t:disliked", "t:common", `p:b${i % 5}`], flip ? 1 : 0));
  }
  const model = train(rows)!;
  const f = (...keys: string[]): Feature[] => keys.map((k) => ({ k, n: k.slice(2), g: groupOf(k) }));
  const liked = scoreFeatures(model, f("t:liked"))!;
  const disliked = scoreFeatures(model, f("t:disliked"))!;
  const common = scoreFeatures(model, f("t:common"))!;
  assert.ok(liked.score > 70, `liked should score above 70, got ${liked.score}`);
  assert.ok(disliked.score < 30, `disliked should score below 30, got ${disliked.score}`);
  assert.ok(Math.abs(common.score - 50) <= 10, `a feature in both classes should be near 50, got ${common.score}`);
  assert.deepEqual(liked.reasons, ["liked"]);
  assert.deepEqual(disliked.reasons, ["disliked"]);
  assert.equal(scoreFeatures(model, f("t:never-seen")), null);
  const mixed = scoreFeatures(model, f("t:liked", "t:disliked", "p:a1", "t:never-seen"))!;
  const factors = mixed.groups.flatMap((g) => g.factors);
  assert.deepEqual(
    factors.filter((x) => x.kind === "tag").map((x) => [x.name, Math.sign(x.points)]).sort(),
    [["disliked", -1], ["liked", 1]],
    "the breakdown shows what pulled each way",
  );
  const total = mixed.groups.reduce((a, g) => a + g.points, 0);
  assert.ok(Math.abs(mixed.baseline + total - mixed.score) <= mixed.groups.length, `group shares add up to the score: ${mixed.baseline} + ${total} vs ${mixed.score}`);
  assert.deepEqual(mixed.groups.map((g) => g.name).sort(), ["Performers", "Themes"], "tags are grouped by category; performers are a group of their own");
  assert.deepEqual(mixed.unknown, [{ kind: "tag", name: "never-seen" }]);
  assert.equal(factors.find((x) => x.name === "liked")!.adds, 60, "evidence counts the adds behind a factor");
  assert.ok(model.auc > 0.7, `noisy but learnable data should give a high AUC, got ${model.auc}`);
  assert.deepEqual(train(rows)!.w, model.w, "training is deterministic");
  assert.equal(train(rows.slice(0, 30)), null, "too few examples gives no model");
  for (const [g, b] of model.beta) assert.ok(b >= 0, `group weights are never negative (${g}: ${b})`);

  // A tag on 2 adds and no skips says little; one on 40 adds and no skips says a lot.
  const sparse: Example[] = [];
  for (let i = 0; i < 40; i++) sparse.push(ex(["t:strong", "t:x"], 1));
  for (let i = 0; i < 2; i++) sparse.push(ex(["t:rare", "t:x"], 1));
  for (let i = 0; i < 40; i++) sparse.push(ex(["t:x"], i % 4 === 0 ? 1 : 0));
  const sw = smoothedWeights(sparse, sparse.map(() => 1));
  assert.ok(sw.get("t:rare")! < sw.get("t:strong")! / 3, `a 2-0 tag weighs far less than a 40-0 one (${sw.get("t:rare")} vs ${sw.get("t:strong")})`);
  // A common tag added a bit less often than usual leans skip a little, not a lot.
  const usual: Example[] = [];
  for (let i = 0; i < 400; i++) usual.push(ex(i % 2 ? ["t:usual"] : ["t:y"], i % 5 === 0 ? 0 : 1));
  for (let i = 0; i < 40; i++) usual.push(ex(["t:usual"], i % 4 === 0 ? 0 : 1));
  const uw = smoothedWeights(usual, usual.map(() => 1)).get("t:usual")!;
  assert.ok(uw < 0 && uw > -0.3, `a 75%-added tag against an 80% base rate leans skip only slightly, got ${uw}`);

  const skip = 1, auto = 2;
  assert.equal(labelMovie({ tags: [skip], monitored: false, hasFile: false }, skip, auto), 0);
  assert.equal(labelMovie({ tags: [], monitored: true, hasFile: false }, skip, auto), 1);
  assert.equal(labelMovie({ tags: [], monitored: false, hasFile: true }, skip, auto), 1);
  assert.equal(labelMovie({ tags: [], monitored: false, hasFile: false }, skip, auto), 0, "an add the user later removed is a skip");
  assert.ok(isRemovedAdd({ tags: [], monitored: false, hasFile: false }, skip, auto));
  assert.ok(!isRemovedAdd({ tags: [skip], monitored: false, hasFile: false }, skip, auto), "a scout skip isn't a removed add");
  assert.ok(!isRemovedAdd({ tags: [auto], monitored: false, hasFile: false }, skip, auto), "an unmonitored auto-add isn't a removed add");
  assert.equal(labelMovie({ tags: [auto], monitored: true, hasFile: false }, skip, auto), null, "a kept auto-add isn't the user's decision");
  assert.equal(labelMovie({ tags: [auto], monitored: false, hasFile: false }, skip, auto), 0, "an auto-add the user unmonitored is a skip");

  const t = model.thresholds;
  assert.equal(t.length, 10);
  for (let i = 1; i < t.length; i++) {
    assert.ok(t[i].recall <= t[i - 1].recall, "recall falls as the threshold rises");
  }
  assert.ok(t[t.length - 1].precision >= t[0].precision, "a high threshold is at least as precise as a low one");

  assert.deepEqual(
    ratingWeights([ex([], 1, 90), ex([], 1, 60), ex([], 1, 90), ex([], 1), ex([], 0)]),
    [1.25, 0.5, 1.25, 1, 1],
    "ratings weigh 0.5-1.5 by rank among rated adds, ties shared; unrated adds and skips weigh 1",
  );
  // Same adds and skips; only the ratings say which of the two liked tags is liked more.
  const rated: Example[] = [];
  for (let i = 0; i < 60; i++) {
    rated.push(ex(["t:loved", "t:shared"], 1, 95));
    rated.push(ex(["t:meh", "t:shared"], 1, 60));
    rated.push(ex(["t:loved", "t:meh", "t:other"], 0));
    rated.push(ex(["t:other"], 0));
  }
  const rm = train(rated)!;
  assert.ok(rm.w.get("t:loved")! > rm.w.get("t:meh")!, "a highly rated add pulls its features up more than a low-rated one");
  assert.ok((rm.ratingCorrelation ?? 0) > 0.5, `scores should track ratings on held-out adds, got ${rm.ratingCorrelation}`);
  assert.equal(model.ratingCorrelation, undefined, "no ratings, no correlation");
  assert.equal(spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(spearman([1, 2, 3], [30, 20, 10]), -1);

  assert.equal(auc([{ s: 1, y: 1 }, { s: 0, y: 0 }]), 1);
  assert.equal(auc([{ s: 0, y: 1 }, { s: 0, y: 0 }]), 0.5);

  const cats: CategoryMap = new Map([["vr", "Misc"], ["4k available", "Misc"], ["60 fps", "Shot Type"], ["doggy style", "Acts"], ["facial", "Finishers"], ["office", "Locations"]]);
  const fromMovie = movieFeatures(
    { id: 1, monitored: true, hasFile: false, studioForeignId: "S", studioTitle: "Studio", performerForeignIds: ["P"], performerNames: ["Pat"], genres: ["VR", "4K Available", "60 FPS", "Doggy Style", "Facial", "Office"] },
    cats,
  );
  const fromScene = sceneFeatures(
    {
      studio: { id: "S", name: "Studio" },
      performers: [{ performer: { id: "P", name: "Pat", gender: null }, as: null }],
      tags: ["vr", "4K Available", "60 FPS", "Doggy Style", "Facial", "Office"].map((name) => ({ id: name, name })),
    },
    cats,
  );
  assert.deepEqual(fromMovie.map((x) => [x.k, x.g]), fromScene.map((x) => [x.k, x.g]), "Whisparr and StashDB scenes map to the same features and groups");
  assert.deepEqual(fromMovie.map((x) => x.n), ["Studio", "Pat", "VR", "Office"], "file details, sex acts and finishers are ignored; other Misc tags are kept");
  assert.equal(sceneFeatures({ studio: null, performers: [], tags: [{ id: "u", name: "Brand New Tag" }] }, cats)[0].g, "Other", "uncategorised tags go to Other");
  console.log("preferenceScorer.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  demo();
}
