import { strict as assert } from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { AppConfig } from "./config.js";
import { isLocalStashConfigured, isWhisparrConfigured } from "./config.js";
import type { LocalStashClient } from "./localStashClient.js";
import { AUTO_TAG_LABEL, SKIP_TAG_LABEL, type WhisparrClient, type WhisparrScene } from "./whisparrClient.js";
import type { Scene, ScenePreference, ScoreFactorKind } from "../shared/types.js";

/**
 * Predicts how likely a scene is to be added rather than skipped, as a 0-100 score.
 *
 * Logistic regression over binary studio / performer / tag features, trained on the user's own
 * Whisparr decisions, then Platt-calibrated on held-out folds so the number means something:
 * 80 ≈ "about 80% of scenes like this get added" (classes weighted equally, 50 = no lean).
 * Chosen over Naive Bayes and kNN by cross-validation on real data (AUC 0.89 vs 0.84-0.86).
 */

interface Feature {
  k: string;
  n: string;
}

interface Example {
  keys: string[];
  y: 0 | 1;
  /** Local Stash rating (0-100) of a kept scene; adds only. */
  rating?: number;
}

const MIN_PER_LABEL = 20;
const MIN_FEATURE_COUNT = 2;
const FOLDS = 5;
const EPOCHS = 30;
const LEARNING_RATE = 0.3;
const L2 = 0.001;
const SEED = 1;
const MAX_REASONS = 3;
const RATINGS_TTL_MS = 10 * 60_000;

const round2 = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * 100) / 100);

function feature(kind: "s" | "p" | "t", id: string, name: string): Feature {
  return { k: `${kind}:${kind === "t" ? id.toLowerCase() : id}`, n: name };
}

export function movieFeatures(m: WhisparrScene): Feature[] {
  const out: Feature[] = [];
  if (m.studioForeignId) out.push(feature("s", m.studioForeignId, m.studioTitle ?? m.studioForeignId));
  (m.performerForeignIds ?? []).forEach((id, i) => out.push(feature("p", id, m.performerNames?.[i] ?? id)));
  for (const g of m.genres ?? []) out.push(feature("t", g, g));
  return out;
}

export function sceneFeatures(s: Pick<Scene, "studio" | "performers" | "tags">): Feature[] {
  const out: Feature[] = [];
  if (s.studio) out.push(feature("s", s.studio.id, s.studio.name));
  for (const p of s.performers) out.push(feature("p", p.performer.id, p.performer.name));
  for (const t of s.tags) out.push(feature("t", t.name, t.name));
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
const logit = (p: number) => {
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  return Math.log(q / (1 - q));
};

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

interface Lr {
  w: Map<string, number>;
  b: number;
}

/** Inputs scaled by 1/sqrt(n) so a scene with 40 tags doesn't swamp one with 5. */
function known(lr: Lr, keys: string[]): string[] {
  return keys.filter((k) => lr.w.has(k));
}

function rawLogit(lr: Lr, keys: string[]): number {
  const ks = known(lr, keys);
  const n = Math.sqrt(ks.length) || 1;
  return lr.b + ks.reduce((a, k) => a + lr.w.get(k)!, 0) / n;
}

/**
 * L2 logistic regression, class-balanced, AdaGrad SGD. Deterministic for a given seed.
 * Features are mapped to array indexes up front: it retrains on every skip, on the server's only thread.
 */
function trainLr(rows: Example[], seed = SEED): Lr {
  const rowWeight = ratingWeights(rows);
  const counts = new Map<string, number>();
  for (const r of rows) for (const k of r.keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  const vocab: string[] = [];
  const index = new Map<string, number>();
  for (const [k, c] of counts) if (c >= MIN_FEATURE_COUNT) index.set(k, vocab.push(k) - 1);
  const xs = rows.map((r) => Int32Array.from(r.keys.filter((k) => index.has(k)), (k) => index.get(k)!));
  const ys = rows.map((r) => r.y);
  const mass = [0, 0];
  rows.forEach((r, i) => (mass[r.y] += rowWeight[i]));
  const total = mass[0] + mass[1];
  const classWeight = [total / (2 * mass[0]), total / (2 * mass[1])];
  const w = new Float64Array(vocab.length);
  const g2 = new Float64Array(vocab.length).fill(1e-8);
  let b = 0;
  let gb = 1e-8;
  const rand = rng(seed);
  const order = Int32Array.from(rows, (_, i) => i);
  for (let epoch = 0; epoch < EPOCHS; epoch++) {
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (const r of order) {
      const x = xs[r];
      const n = Math.sqrt(x.length) || 1;
      let z = 0;
      for (const k of x) z += w[k];
      const err = (sigmoid(b + z / n) - ys[r]) * classWeight[ys[r]] * rowWeight[r];
      gb += err * err;
      b -= (LEARNING_RATE * err) / Math.sqrt(gb);
      for (const k of x) {
        const g = err / n + L2 * w[k];
        g2[k] += g * g;
        w[k] -= (LEARNING_RATE * g) / Math.sqrt(g2[k]);
      }
    }
  }
  return { w: new Map(vocab.map((k, i) => [k, w[i]])), b };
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

export interface TrainedModel {
  lr: Lr;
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
    const lr = trainLr(trainRows);
    for (const r of test) {
      const x = rawLogit(lr, r.keys);
      heldOut.push({ x, y: r.y });
      if (r.y === 1 && r.rating !== undefined) ratedHeldOut.push({ x, rating: r.rating });
    }
  }
  const platt = fitPlatt(heldOut);
  const lr = trainLr(rows);
  const evidence = new Map<string, [number, number]>();
  for (const r of rows) {
    for (const k of new Set(r.keys)) {
      if (!lr.w.has(k)) continue;
      const e = evidence.get(k) ?? [0, 0];
      e[r.y === 1 ? 0 : 1]++;
      evidence.set(k, e);
    }
  }
  return {
    lr,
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
const SHAPLEY_PERMUTATIONS = 200;

/**
 * Splits (score - baseline) between the features so the shares add up: each feature's average
 * effect when added in a random order (sampled Shapley values, seeded so a score always explains
 * the same way). Taking one feature out at a time understates every one of them when many agree.
 */
function shapley(keys: string[], weight: (k: string) => number, prob: (sum: number, n: number) => number): number[] {
  const out = new Array<number>(keys.length).fill(0);
  const rand = rng(SEED);
  const order = keys.map((_, i) => i);
  let perm = order;
  for (let s = 0; s < SHAPLEY_PERMUTATIONS; s++) {
    // Each random order is followed by its reverse, which cancels much of the sampling noise.
    perm = s % 2 === 0 ? shuffle(order, rand) : [...perm].reverse();
    let sum = 0;
    let prev = prob(0, 0);
    perm.forEach((i, n) => {
      sum += weight(keys[i]);
      const next = prob(sum, n + 1);
      out[i] += next - prev;
      prev = next;
    });
  }
  return out.map((v) => v / SHAPLEY_PERMUTATIONS);
}

export function scoreFeatures(model: TrainedModel, features: Feature[]): ScenePreference | null {
  const byKey = new Map(features.map((f) => [f.k, f]));
  const keys = known(model.lr, [...byKey.keys()]);
  if (keys.length === 0) return null;
  const prob = (ks: string[]) => sigmoid(model.platt.a * (ks.length ? rawLogit(model.lr, ks) : model.lr.b) + model.platt.c);
  const p = prob(keys);
  const score = Math.round(100 * p);
  // Explain what moved the score away from where a scene with no signal would land (not from 50).
  const baseline = prob([]);
  const shares = shapley(
    keys,
    (k) => model.lr.w.get(k)!,
    (sum, n) => sigmoid(model.platt.a * (model.lr.b + (n ? sum / Math.sqrt(n) : 0)) + model.platt.c),
  );
  const factors = keys
    .map((k, i) => {
      const [adds, skips] = model.evidence?.get(k) ?? [0, 0];
      return { kind: KIND[k[0]], name: byKey.get(k)!.n, points: Math.round(100 * shares[i]), adds, skips };
    })
    .sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  const unknown = [...byKey.values()].filter((f) => !model.lr.w.has(f.k)).map((f) => ({ kind: KIND[f.k[0]], name: f.n }));
  const sign = p >= baseline ? 1 : -1;
  const reasons = keys
    .map((k) => ({ k, w: model.lr.w.get(k)! * sign }))
    .filter((r) => r.w > 0)
    .sort((a, b) => b.w - a.w)
    .slice(0, MAX_REASONS)
    .map((r) => byKey.get(r.k)!.n);
  return { score, reasons, baseline: Math.round(100 * baseline), overall: { adds: model.adds, skips: model.skips }, factors, unknown };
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

  constructor(
    private readonly cfg: AppConfig,
    private readonly whisparr: WhisparrClient,
    private readonly localStash: LocalStashClient,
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
      const [movies, skipTag, autoTag, ratings] = await Promise.all([
        this.whisparr.getMovies(),
        this.whisparr.findTagId(SKIP_TAG_LABEL),
        this.whisparr.findTagId(AUTO_TAG_LABEL),
        this.currentRatings(),
      ]);
      const rows: Example[] = [];
      const signature: string[] = [];
      let removed = 0;
      for (const m of movies) {
        const y = labelMovie(m, skipTag, autoTag);
        if (y === null) continue;
        if (y === 0 && isRemovedAdd(m, skipTag, autoTag)) removed++;
        const id = m.stashId ?? m.foreignId;
        const rating = y === 1 && id ? ratings.get(id) : undefined;
        rows.push({ keys: movieFeatures(m).map((f) => f.k), y, rating });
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
    return this.model ? scoreFeatures(this.model, sceneFeatures(scene)) : null;
  }

  /** Returns copies with `preference` set; never mutates scenes held in feed caches. */
  async annotate<T extends { scenes: Scene[] }>(result: T): Promise<T> {
    if (!this.cfg.preferenceScoring) return result;
    await this.refresh();
    const model = this.model;
    if (!model) return result;
    const scenes = result.scenes.map((s) => {
      const preference = scoreFeatures(model, sceneFeatures(s));
      return preference ? { ...s, preference } : s;
    });
    if (this.cfg.preferenceSortPages) {
      scenes.sort((a, b) => (b.preference?.score ?? -1) - (a.preference?.score ?? -1));
    }
    return { ...result, scenes };
  }
}

function demo(): void {
  const rows: Example[] = [];
  // Real decisions are noisy; perfectly separable data would make the calibration infinitely steep.
  for (let i = 0; i < 70; i++) {
    const flip = i % 7 === 0;
    rows.push({ keys: ["t:liked", "t:common", `p:a${i % 5}`], y: flip ? 0 : 1 });
    rows.push({ keys: ["t:disliked", "t:common", `p:b${i % 5}`], y: flip ? 1 : 0 });
  }
  const model = train(rows)!;
  const f = (...keys: string[]) => keys.map((k) => ({ k, n: k.slice(2) }));
  const liked = scoreFeatures(model, f("t:liked"))!;
  const disliked = scoreFeatures(model, f("t:disliked"))!;
  const common = scoreFeatures(model, f("t:common"))!;
  assert.ok(liked.score > 70, `liked should score above 70, got ${liked.score}`);
  assert.ok(disliked.score < 30, `disliked should score below 30, got ${disliked.score}`);
  assert.ok(Math.abs(common.score - 50) <= 10, `a feature in both classes should be near 50, got ${common.score}`);
  assert.deepEqual(liked.reasons, ["liked"]);
  assert.deepEqual(disliked.reasons, ["disliked"]);
  assert.equal(scoreFeatures(model, f("t:never-seen")), null);
  const mixed = scoreFeatures(model, f("t:liked", "t:disliked", "t:never-seen"))!;
  assert.deepEqual(mixed.factors.map((x) => [x.name, Math.sign(x.points)]).sort(), [["disliked", -1], ["liked", 1]], "the breakdown shows what pulled each way");
  const total = mixed.factors.reduce((a, x) => a + x.points, 0);
  assert.ok(Math.abs(mixed.baseline + total - mixed.score) <= mixed.factors.length, `shares add up to the score: ${mixed.baseline} + ${total} vs ${mixed.score}`);
  assert.deepEqual(mixed.unknown, [{ kind: "tag", name: "never-seen" }]);
  assert.deepEqual(mixed.factors.find((x) => x.name === "liked")!.adds, 60, "evidence counts the adds behind a factor");
  assert.ok(model.auc > 0.7, `noisy but learnable data should give a high AUC, got ${model.auc}`);
  assert.deepEqual(train(rows)!.lr.w, model.lr.w, "training is deterministic");
  assert.equal(train(rows.slice(0, 30)), null, "too few examples gives no model");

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
    ratingWeights([{ keys: [], y: 1, rating: 90 }, { keys: [], y: 1, rating: 60 }, { keys: [], y: 1, rating: 90 }, { keys: [], y: 1 }, { keys: [], y: 0 }]),
    [1.25, 0.5, 1.25, 1, 1],
    "ratings weigh 0.5-1.5 by rank among rated adds, ties shared; unrated adds and skips weigh 1",
  );
  // Same adds and skips; only the ratings say which of the two liked tags is liked more.
  const rated: Example[] = [];
  for (let i = 0; i < 60; i++) {
    rated.push({ keys: ["t:loved", "t:shared"], y: 1, rating: 95 });
    rated.push({ keys: ["t:meh", "t:shared"], y: 1, rating: 60 });
    rated.push({ keys: ["t:loved", "t:meh", "t:other"], y: 0 });
    rated.push({ keys: ["t:other"], y: 0 });
  }
  const rm = train(rated)!;
  assert.ok(rm.lr.w.get("t:loved")! > rm.lr.w.get("t:meh")!, "a highly rated add pulls its features up more than a low-rated one");
  assert.ok((rm.ratingCorrelation ?? 0) > 0.5, `scores should track ratings on held-out adds, got ${rm.ratingCorrelation}`);
  assert.equal(model.ratingCorrelation, undefined, "no ratings, no correlation");
  assert.equal(spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(spearman([1, 2, 3], [30, 20, 10]), -1);

  assert.equal(auc([{ s: 1, y: 1 }, { s: 0, y: 0 }]), 1);
  assert.equal(auc([{ s: 0, y: 1 }, { s: 0, y: 0 }]), 0.5);

  const fromMovie = movieFeatures({ id: 1, monitored: true, hasFile: false, studioForeignId: "S", studioTitle: "Studio", performerForeignIds: ["P"], performerNames: ["Pat"], genres: ["VR"] });
  const fromScene = sceneFeatures({ studio: { id: "S", name: "Studio" }, performers: [{ performer: { id: "P", name: "Pat", gender: null }, as: null }], tags: [{ id: "x", name: "vr" }] });
  assert.deepEqual(fromMovie.map((x) => x.k), fromScene.map((x) => x.k), "Whisparr and StashDB scenes map to the same feature keys");
  console.log("preferenceScorer.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  demo();
}
