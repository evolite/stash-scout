import { strict as assert } from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { AppConfig } from "./config.js";
import { isLocalStashConfigured, isWhisparrConfigured } from "./config.js";
import type { LocalStashClient, Opinion } from "./localStashClient.js";
import { AUTO_TAG_LABEL, SKIP_TAG_LABEL, type WhisparrClient, type WhisparrScene } from "./whisparrClient.js";
import type { PerformerAttributes, Scene, ScenePreference, ScoreFactor } from "../shared/types.js";
import { typeKeys, type PerformerTypes } from "./performerAttributes.js";
import type { LoggedScore } from "./decisionLog.js";

/**
 * Predicts how likely a scene is to be added rather than skipped, as a 0-100 score.
 *
 * It's about who and which studio, not tags: adds and skips share most of their tags, and on real
 * decisions tags added almost nothing to studio and performers (held-out AUC 0.873 vs 0.868).
 * Each studio and performer carries two kinds of opinion:
 * - history: a smoothed add rate against the user's base rate (log-odds), so 2 adds and 0 skips
 *   says little until more decisions back it up;
 * - the user's own rating and favourite in local Stash, the rating read against their other ratings.
 *   Unrated means unknown, never bad: nearly everything in the library is rated, so "has a rating"
 *   would only tell library from feed.
 * Watch history from local Stash (plays, o-count and watch time per studio and performer, a scene's
 * own plays left out, and plays weighting unrated adds) was tried on 2026-12-02 and dropped: AUC 0.814
 * with or without it, input weights near 0, and scores still didn't follow watching (ρ 0.00). Plays do
 * follow ratings (ρ 0.20, watch time 0.31), so the ratings already carry what they say.
 * Performers' looks on StashDB (ethnicity, hair, eyes, height, cup, breasts, tattoos, piercings,
 * age in the scene) give a new face a score before there's any history: each look gets a smoothed add
 * rate like a performer does, and a performer's type score is the mean over their looks. On 2026-12-02
 * it lifted AUC on scenes with no known performer from 0.765 to 0.849 (0.814 → 0.819 overall).
 * Release date alone predicts add vs skip (AUC 0.81: library adds are older, feed skips new), and age
 * in the scene partly tracks it, but on scenes released in the last year age still helped new faces
 * (0.701 without it, 0.744 with; few decisions), so it stays.
 * A logistic regression with never-negative weights combines the seven inputs, and the result is
 * Platt-calibrated on held-out folds: 80 ≈ "about 80% of scenes like this get added" (classes
 * weighted equally, 50 = no lean).
 */

interface Feature {
  k: string;
  n: string;
  g: "studio" | "performers";
  /** Local Stash rating as a rank among the user's other ratings, -0.5 (lowest) to 0.5 (highest). */
  r?: number;
  /** The raw 0-100 rating, for showing. */
  rating?: number;
  favorite?: boolean;
  /** A performer's looks on StashDB as feature keys (see `typeKeys`), so a new face can be read by type. */
  t?: string[];
}

type Input = Pick<Feature, "k" | "g" | "r" | "favorite" | "t">;

export interface Example {
  feats: Input[];
  y: 0 | 1;
  /** Local Stash rating (0-100) of a kept scene; adds only. */
  rating?: number;
  /** When the decision was made (ISO date), for testing on the newest decisions. */
  at?: string;
  /** Made in the app (in the decision log), not imported from an existing library. */
  inApp?: boolean;
  /** When the scene was released (ISO date), to compare decisions from the same era. */
  released?: string;
}

/** Ratings and favourites by StashDB id, ratings already ranked against the user's others. */
interface Opinions {
  performers: ReadonlyMap<string, { r?: number; rating?: number; favorite: boolean }>;
  studios: ReadonlyMap<string, { r?: number; rating?: number; favorite: boolean }>;
  /** Performers' looks from StashDB, by id. */
  types?: ReadonlyMap<string, PerformerAttributes>;
}

const NO_OPINIONS: Opinions = { performers: new Map(), studios: new Map() };

interface LocalData {
  at: number;
  sceneRatings: Map<string, number>;
  opinions: Opinions;
  version: string;
}

/** How long to wait before asking an unreachable local Stash again, so page loads don't hammer it. */
const LOCAL_RETRY_MS = 60_000;

function toOpinions(raw: Map<string, Opinion>): Opinions["performers"] {
  const rated = new Map([...raw].flatMap(([id, o]) => (o.rating !== null ? [[id, o.rating] as [string, number]] : [])));
  const r = rankRatings(rated);
  return new Map([...raw].map(([id, o]) => [id, { r: r.get(id), rating: o.rating ?? undefined, favorite: o.favorite }]));
}

function hashOf(h: number, text: string): number {
  for (const ch of text) h = (Math.imul(h, 31) + ch.codePointAt(0)!) | 0;
  return h;
}

/** Changes when any rating or favourite does, so the scorer knows to retrain. */
function opinionsVersion(raw: { performers: Map<string, Opinion>; studios: Map<string, Opinion> }): string {
  let h = 0;
  for (const m of [raw.performers, raw.studios]) {
    for (const [id, o] of m) h = hashOf(h, `${id}${o.rating}${o.favorite ? 1 : 0}`);
  }
  return `${raw.performers.size}:${raw.studios.size}:${h}`;
}

const MIN_PER_LABEL = 20;
const MIN_FEATURE_COUNT = 2;
/** Pseudo-decisions at the base rate blended into every studio's and performer's counts. */
const SMOOTHING = 5;
const FOLDS = 5;
const LEVEL2_ITERATIONS = 400;
const LEVEL2_STEP = 0.5;
const LEVEL2_L2 = 0.01;
const SEED = 1;
const MAX_REASONS = 3;
const RATINGS_TTL_MS = 10 * 60_000;
/** StashDB requests (100 performers each) per refresh for looks not cached yet, so browsing keeps the rate limit. */
const TYPE_FETCH_REQUESTS = 3;

const round2 = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * 100) / 100);

function withOpinion(f: Pick<Feature, "k" | "n" | "g">, id: string, ops: Opinions): Feature {
  const o = (f.g === "studio" ? ops.studios : ops.performers).get(id);
  return o ? { ...f, r: o.r, rating: o.rating, favorite: o.favorite || undefined } : f;
}

function withType(f: Feature, attrs: Partial<PerformerAttributes> | undefined, date: string | null | undefined): Feature {
  const t = attrs ? typeKeys(attrs, date) : [];
  return t.length > 0 ? { ...f, t } : f;
}

function movieFeatures(m: WhisparrScene, ops: Opinions = NO_OPINIONS): Feature[] {
  const out: Feature[] = [];
  if (m.studioForeignId) out.push(withOpinion({ k: `s:${m.studioForeignId}`, n: m.studioTitle ?? m.studioForeignId, g: "studio" }, m.studioForeignId, ops));
  (m.performerForeignIds ?? []).forEach((id, i) =>
    out.push(withType(withOpinion({ k: `p:${id}`, n: m.performerNames?.[i] ?? id, g: "performers" }, id, ops), ops.types?.get(id), m.releaseDate)),
  );
  return out;
}

/** A feed scene's features; its performers' looks come with the scene, or from the cache. */
function sceneFeatures(s: Pick<Scene, "studio" | "performers" | "release_date">, ops: Opinions = NO_OPINIONS): Feature[] {
  const out: Feature[] = [];
  if (s.studio) out.push(withOpinion({ k: `s:${s.studio.id}`, n: s.studio.name, g: "studio" }, s.studio.id, ops));
  for (const { performer: p } of s.performers) {
    const attrs = p.birth_date === undefined ? ops.types?.get(p.id) : p;
    out.push(withType(withOpinion({ k: `p:${p.id}`, n: p.name, g: "performers" }, p.id, ops), attrs, s.release_date));
  }
  return out;
}

/** Ranks each rating among all of them, as -0.5 (lowest) to 0.5 (highest), ties sharing their place. */
function rankRatings(ratings: Map<string, number>): Map<string, number> {
  const ids = [...ratings.keys()];
  const rk = ranks(ids.map((id) => ratings.get(id)!));
  return new Map(ids.map((id, i) => [id, ids.length > 1 ? (rk[i] - 1) / (ids.length - 1) - 0.5 : 0]));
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
function isRemovedAdd(m: Pick<WhisparrScene, "tags" | "monitored" | "hasFile">, skipTag: number | null, autoTag: number | null): boolean {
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
function ratingWeights(rows: Example[]): number[] {
  const rated = rows.flatMap((r, i) => (r.y === 1 && r.rating !== undefined ? [i] : []));
  const w = rows.map(() => 1);
  if (rated.length >= 2) {
    const rk = ranks(rated.map((i) => rows[i].rating!));
    rated.forEach((i, j) => (w[i] = 0.5 + (rk[j] - 1) / (rated.length - 1)));
  }
  return w;
}

function spearman(xs: number[], ys: number[]): number {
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
  /** Smoothed log-odds of each studio and performer against the base rate. */
  w: Map<string, number>;
  /** How much each input counts; never negative. */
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
    for (const k of new Set(r.feats.flatMap((f) => [f.k, ...(f.t ?? [])]))) {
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

/**
 * The model's inputs, split by the studio or performer they come from so a score can be explained
 * per person. A scene's input value is the sum of its parts:
 * - studio, studioRating, studioFavorite: the studio's history, rating rank and favourite;
 * - performers: history averaged as sum / sqrt(n), so a big cast doesn't swamp the studio;
 * - performerRating: mean rating rank of the rated performers; performerFavorite: 1 if any is a favourite;
 * - performerType: mean over performers of how their looks fare (each look's smoothed add rate, averaged).
 */
const INPUT_NAMES = {
  studio: { history: "studio", rating: "studioRating", favorite: "studioFavorite", type: "studioType" },
  performers: { history: "performers", rating: "performerRating", favorite: "performerFavorite", type: "performerType" },
} as const;

const TYPE_INPUT = INPUT_NAMES.performers.type;

type Part = { k: string; input: string; v: number };
type Divisors = { history: number; rating: number; favorite: number; type: number };

/** How a performer's looks fare with the user: the mean smoothed log-odds of the looks seen often enough. */
function typeScore(f: Input, w: Map<string, number>): number | undefined {
  const known = (f.t ?? []).filter((k) => w.has(k));
  return known.length > 0 ? known.reduce((a, k) => a + w.get(k)!, 0) / known.length : undefined;
}

function partsOf(f: Input, w: Map<string, number>, divideBy: Divisors): Part[] {
  const names = INPUT_NAMES[f.g];
  const out: Part[] = [];
  if (w.has(f.k)) out.push({ k: f.k, input: names.history, v: w.get(f.k)! / divideBy.history });
  if (f.r !== undefined) out.push({ k: f.k, input: names.rating, v: f.r / divideBy.rating });
  if (f.favorite) out.push({ k: f.k, input: names.favorite, v: 1 / divideBy.favorite });
  const type = typeScore(f, w);
  if (type !== undefined) out.push({ k: f.k, input: names.type, v: type / divideBy.type });
  return out;
}

function inputParts(w: Map<string, number>, feats: Input[]): Part[] {
  const seen = new Set<string>();
  const fs = feats.filter((f) => !seen.has(f.k) && seen.add(f.k));
  const ps = fs.filter((f) => f.g === "performers");
  const performers = {
    history: Math.sqrt(ps.filter((f) => w.has(f.k)).length),
    rating: ps.filter((f) => f.r !== undefined).length,
    favorite: ps.filter((f) => f.favorite).length,
    type: ps.filter((f) => typeScore(f, w) !== undefined).length,
  };
  const studio = { history: 1, rating: 1, favorite: 1, type: 1 };
  return fs.flatMap((f) => partsOf(f, w, f.g === "studio" ? studio : performers));
}

function inputValues(w: Map<string, number>, feats: Input[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of inputParts(w, feats)) out.set(p.input, (out.get(p.input) ?? 0) + p.v);
  return out;
}

function logitOf(m: Level2, feats: Input[]): number {
  let z = m.b;
  for (const [g, v] of inputValues(m.w, feats)) z += (m.beta.get(g) ?? 0) * v;
  return z;
}

/** Class-balanced logistic regression over the inputs, projected gradient descent keeping every weight >= 0. */
function gradient(xs: Map<string, number>[], ys: (0 | 1)[], beta: Map<string, number>, b: number, weight: (i: number) => number) {
  const grad = new Map([...beta.keys()].map((g) => [g, 0]));
  let gb = 0;
  xs.forEach((x, i) => {
    let z = b;
    for (const [g, v] of x) z += beta.get(g)! * v;
    const err = (sigmoid(z) - ys[i]) * weight(i);
    gb += err;
    for (const [g, v] of x) grad.set(g, grad.get(g)! + err * v);
  });
  return { grad, gb };
}

function fitInputWeights(xs: Map<string, number>[], ys: (0 | 1)[], rowWeight: number[]): { beta: Map<string, number>; b: number } {
  const groups = [...new Set(xs.flatMap((x) => [...x.keys()]))];
  const beta = new Map(groups.map((g) => [g, 0.3]));
  let b = 0;
  const mass = [0, 0];
  ys.forEach((y, i) => (mass[y] += rowWeight[i]));
  const total = mass[0] + mass[1];
  const classWeight = [total / (2 * mass[0]), total / (2 * mass[1])];
  for (let it = 0; it < LEVEL2_ITERATIONS; it++) {
    const { grad, gb } = gradient(xs, ys, beta, b, (i) => classWeight[ys[i]] * rowWeight[i]);
    b -= (LEVEL2_STEP * gb) / xs.length;
    for (const g of groups) beta.set(g, Math.max(0, beta.get(g)! - LEVEL2_STEP * (grad.get(g)! / xs.length + LEVEL2_L2 * beta.get(g)!)));
  }
  return { beta, b };
}

/**
 * The input weights are fit on out-of-fold history: scored with add rates that already counted the
 * row's own decision, history would look more telling than it is. Ratings and favourites don't come
 * from the decisions, so they need no such care.
 */
function fitLevels(rows: Example[]): Level2 {
  const rowWeight = ratingWeights(rows);
  const order = shuffle(rows.map((_, i) => i), rng(SEED));
  const fold = new Array<number>(rows.length);
  order.forEach((i, j) => (fold[i] = j % FOLDS));
  const xs = new Array<Map<string, number>>(rows.length);
  for (let f = 0; f < FOLDS; f++) {
    const inner = rows.flatMap((_, i) => (fold[i] !== f ? [i] : []));
    const w = smoothedWeights(inner.map((i) => rows[i]), inner.map((i) => rowWeight[i]));
    rows.forEach((r, i) => {
      if (fold[i] === f) xs[i] = inputValues(w, r.feats);
    });
  }
  const { beta, b } = fitInputWeights(xs, rows.map((r) => r.y), rowWeight);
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

function auc(points: { s: number; y: 0 | 1 }[]): number {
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

interface ThresholdRow {
  t: number;
  /** Of held-out scenes scoring >= t, the share that were adds (classes weighted equally). */
  precision: number;
  /** Share of held-out adds scoring >= t. */
  recall: number;
}

export interface ScoreHistogram {
  adds: number[];
  skips: number[];
}

const HISTOGRAM_BANDS = 10;

function histogramOf(points: { s: number; y: 0 | 1 }[]): ScoreHistogram {
  const out: ScoreHistogram = { adds: new Array<number>(HISTOGRAM_BANDS).fill(0), skips: new Array<number>(HISTOGRAM_BANDS).fill(0) };
  for (const p of points) (p.y === 1 ? out.adds : out.skips)[Math.min(HISTOGRAM_BANDS - 1, Math.floor(p.s / 10))]++;
  return out;
}

interface TrainedModel extends Level2 {
  platt: { a: number; c: number };
  auc: number;
  adds: number;
  skips: number;
  thresholds: ThresholdRow[];
  /** Held-out scores in ten bands (0-9 ... 90-100), counted separately for adds and skips. */
  histogram: ScoreHistogram;
  /** Adds and skips per studio and performer, for explaining a score. */
  evidence: Map<string, [adds: number, skips: number]>;
  /** Held-out rank correlation of score with rating, among rated adds; absent with too few. */
  ratingCorrelation?: number;
  /** AUC on the newest decisions of a model trained only on the older ones; absent with too few dated decisions. */
  recentAuc?: number;
  /** Whether recentAuc was tested on decisions made in the app rather than on all dated ones. */
  recentInApp?: boolean;
  /** Held-out AUC on the decisions `TrainOptions.subset` picks; for the eval script. */
  subsetAuc?: number;
}

const MIN_RATED_FOR_CORRELATION = 20;
/** Share of the dated decisions, newest first, held back to test the model trained on the rest. */
const RECENT_SHARE = 0.2;
const MIN_RECENT_PER_LABEL = 10;

/**
 * How well a model trained on older decisions predicts the newest ones: what the feed and auto-add
 * actually rely on. Unlike shuffled folds it can't learn from decisions made after the ones it's scored on.
 * Tested on the newest decisions made in the app when there are enough: imported library adds and
 * feed skips differ in ways that have nothing to do with taste, which flatters the model.
 */
function recentAuc(rows: Example[]): { auc: number; inApp: boolean } | undefined {
  const dated = rows.filter((r) => r.at).sort((a, b) => a.at!.localeCompare(b.at!));
  const count = (rs: Example[], y: 0 | 1) => rs.filter((r) => r.y === y).length;
  const tryPool = (pool: Example[]): number | undefined => {
    const newer = pool.slice(Math.floor(pool.length * (1 - RECENT_SHARE)));
    if (newer.length === 0 || count(newer, 1) < MIN_RECENT_PER_LABEL || count(newer, 0) < MIN_RECENT_PER_LABEL) return undefined;
    const testSet = new Set(newer);
    const cutAt = newer[0].at!;
    const older = dated.filter((r) => !testSet.has(r) && r.at! < cutAt);
    if (count(older, 1) < MIN_PER_LABEL || count(older, 0) < MIN_PER_LABEL) return undefined;
    const m = fitLevels(older);
    return auc(newer.map((r) => ({ s: logitOf(m, r.feats), y: r.y })));
  };
  const inApp = tryPool(dated.filter((r) => r.inApp));
  if (inApp !== undefined) return { auc: inApp, inApp: true };
  const any = tryPool(dated);
  return any === undefined ? undefined : { auc: any, inApp: false };
}

const MIN_LIVE_PER_LABEL = 10;

/**
 * AUC of the scores the user actually saw, against what each scene's decision is now (an add removed
 * later counts as a skip): the most honest measure, since no model saw these decisions coming.
 */
function liveAuc(logged: LoggedScore[], labels: Map<string, 0 | 1>): { auc?: number; n: number } {
  const points = logged.flatMap((l) => {
    const y = labels.get(l.stashId);
    return y === undefined ? [] : [{ s: l.score, y }];
  });
  const adds = points.filter((p) => p.y === 1).length;
  const ok = adds >= MIN_LIVE_PER_LABEL && points.length - adds >= MIN_LIVE_PER_LABEL;
  return { auc: ok ? auc(points) : undefined, n: points.length };
}

const GATE_MIN_AUC = 0.75;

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

/** Stratified k-fold: every decision scored by a model that didn't learn from it. */
function crossValidate(adds: Example[], skips: Example[]): { heldOut: { x: number; y: 0 | 1; r: Example }[]; ratedHeldOut: { x: number; rating: number }[] } {
  const rand = rng(SEED);
  const pos = shuffle(adds, rand);
  const neg = shuffle(skips, rand);
  const heldOut: { x: number; y: 0 | 1; r: Example }[] = [];
  const ratedHeldOut: { x: number; rating: number }[] = [];
  for (let f = 0; f < FOLDS; f++) {
    const m = fitLevels([...pos.filter((_, i) => i % FOLDS !== f), ...neg.filter((_, i) => i % FOLDS !== f)]);
    for (const r of [...pos.filter((_, i) => i % FOLDS === f), ...neg.filter((_, i) => i % FOLDS === f)]) {
      const x = logitOf(m, r.feats);
      heldOut.push({ x, y: r.y, r });
      if (r.y === 1 && r.rating !== undefined) ratedHeldOut.push({ x, rating: r.rating });
    }
  }
  return { heldOut, ratedHeldOut };
}

function countEvidence(rows: Example[], w: Map<string, number>): Map<string, [number, number]> {
  const evidence = new Map<string, [number, number]>();
  for (const r of rows) {
    for (const k of new Set(r.feats.map((f) => f.k))) {
      if (!w.has(k)) continue;
      const e = evidence.get(k) ?? [0, 0];
      e[r.y === 1 ? 0 : 1]++;
      evidence.set(k, e);
    }
  }
  return evidence;
}

function recentFields(rows: Example[]): Pick<TrainedModel, "recentAuc" | "recentInApp"> {
  const recent = recentAuc(rows);
  return recent ? { recentAuc: recent.auc, recentInApp: recent.inApp } : {};
}

export interface TrainOptions {
  /** Learn the user's type from performers' looks (default true). */
  attributes?: boolean;
  /** Also report the held-out AUC on these decisions (eval script only: functions can't reach the worker). */
  subset?: (r: Example) => boolean;
}

/** The rows as training sees them with some inputs switched off, to measure what each one adds. */
function withOptions(rows: Example[], opts: TrainOptions): Example[] {
  if (opts.attributes !== false) return rows;
  return rows.map((r) => ({ ...r, feats: r.feats.map(({ t: _t, ...f }) => f) }));
}

function subsetAuc(heldOut: { x: number; y: 0 | 1; r: Example }[], subset: TrainOptions["subset"]): number | undefined {
  if (!subset) return undefined;
  const points = heldOut.filter((p) => subset(p.r)).map((p) => ({ s: p.x, y: p.y }));
  const adds = points.filter((p) => p.y === 1).length;
  return adds > 0 && adds < points.length ? auc(points) : undefined;
}

/** Stratified k-fold: held-out predictions calibrate the final model and measure its AUC. */
export function train(allRows: Example[], opts: TrainOptions = {}): TrainedModel | null {
  const rows = withOptions(allRows, opts);
  const adds = rows.filter((r) => r.y === 1);
  const skips = rows.filter((r) => r.y === 0);
  if (adds.length < MIN_PER_LABEL || skips.length < MIN_PER_LABEL) return null;
  const { heldOut, ratedHeldOut } = crossValidate(adds, skips);
  const platt = fitPlatt(heldOut);
  const calibrated = heldOut.map((p) => ({ s: Math.round(100 * sigmoid(platt.a * p.x + platt.c)), y: p.y }));
  const model = fitLevels(rows);
  return {
    ...model,
    evidence: countEvidence(rows, model.w),
    platt,
    auc: auc(heldOut.map((p) => ({ s: p.x, y: p.y }))),
    adds: adds.length,
    skips: skips.length,
    thresholds: thresholdTable(calibrated),
    histogram: histogramOf(calibrated),
    ratingCorrelation:
      ratedHeldOut.length >= MIN_RATED_FOR_CORRELATION
        ? spearman(ratedHeldOut.map((p) => p.x), ratedHeldOut.map((p) => p.rating))
        : undefined,
    ...recentFields(rows),
    subsetAuc: subsetAuc(heldOut, opts.subset),
  };
}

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

function scoreFeatures(model: TrainedModel, features: Feature[]): ScenePreference | null {
  const byKey = new Map(features.map((f) => [f.k, f]));
  const parts = inputParts(model.w, features).map((c) => ({ ...c, v: c.v * (model.beta.get(c.input) ?? 0) }));
  if (parts.length === 0) return null;
  const prob = (sum: number) => sigmoid(model.platt.a * (model.b + sum) + model.platt.c);
  const p = prob(parts.reduce((a, c) => a + c.v, 0));
  const score = Math.round(100 * p);
  // Explain what moved the score away from where a scene with no signal would land (not from 50).
  const baseline = prob(0);
  const shares = shapley(parts.map((c) => c.v), prob);
  const perKey = new Map<string, number>();
  parts.forEach((c, i) => perKey.set(c.k, (perKey.get(c.k) ?? 0) + shares[i]));
  const onlyLooks = new Set([...perKey.keys()].filter((k) => parts.every((c) => c.k !== k || c.input === TYPE_INPUT)));
  const factors: ScoreFactor[] = [...perKey].map(([k, share]) => {
    const f = byKey.get(k)!;
    const [adds, skips] = model.evidence.get(k) ?? [0, 0];
    return {
      kind: f.g === "studio" ? "studio" : "performer",
      name: f.n,
      points: Math.round(100 * share),
      adds,
      skips,
      ...(f.rating !== undefined ? { rating: f.rating } : {}),
      ...(f.favorite ? { favorite: true } : {}),
      ...(onlyLooks.has(k) ? { looks: true } : {}),
    };
  });
  factors.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
  const sign = p >= baseline ? 1 : -1;
  const reasons = [...perKey]
    .filter(([, share]) => share * sign > 0)
    .sort((a, b) => (b[1] - a[1]) * sign)
    .slice(0, MAX_REASONS)
    .map(([k]) => byKey.get(k)!.n);
  return {
    score,
    reasons,
    baseline: Math.round(100 * baseline),
    overall: { adds: model.adds, skips: model.skips },
    factors,
    unknown: features.filter((f) => !perKey.has(f.k)).map((f) => ({ kind: f.g === "studio" ? ("studio" as const) : ("performer" as const), name: f.n })),
  };
}

/** When decisions were made, which the scorer reads from the app's own records. */
export interface DecisionHistory {
  /** Each scene's current decision made in the app, by StashDB id. */
  decisionDates: Map<string, string>;
  /** Scores shown when recent decisions were made. */
  scores: LoggedScore[];
}

const NO_HISTORY: DecisionHistory = { decisionDates: new Map(), scores: [] };

/** One training example per decision in Whisparr, and a signature that changes whenever any of them does. */
function decisionRows(
  movies: WhisparrScene[],
  tags: { skipTag: number | null; autoTag: number | null },
  local: LocalData,
  history: DecisionHistory,
): { rows: Example[]; signature: string; removed: number; labels: Map<string, 0 | 1> } {
  const rows: Example[] = [];
  const signature: string[] = [];
  const labels = new Map<string, 0 | 1>();
  let removed = 0;
  for (const m of movies) {
    const y = labelMovie(m, tags.skipTag, tags.autoTag);
    if (y === null) continue;
    if (y === 0 && isRemovedAdd(m, tags.skipTag, tags.autoTag)) removed++;
    const id = m.stashId ?? m.foreignId;
    if (id) labels.set(id, y);
    const rating = y === 1 && id ? local.sceneRatings.get(id) : undefined;
    const logged = id ? history.decisionDates.get(id) : undefined;
    const at = logged ?? m.added;
    const feats = movieFeatures(m, local.opinions).map(({ k, g, r, favorite, t }) => ({ k, g, r, favorite, t }));
    rows.push({ feats, y, rating, at, inApp: logged !== undefined, released: m.releaseDate });
    signature.push(`${m.id}:${y}:${rating ?? ""}:${logged ?? ""}`);
  }
  return { rows, signature: signature.join(","), removed, labels };
}

/** The decisions the scorer would train on right now, for `scripts/scorer-eval.ts`. */
export async function collectRows(
  whisparr: WhisparrClient,
  localStash: LocalStashClient,
  history: DecisionHistory = NO_HISTORY,
  types?: ReadonlyMap<string, PerformerAttributes>,
): Promise<Example[]> {
  const [movies, skipTag, autoTag, sceneRatings, raw] = await Promise.all([
    whisparr.getMovies(),
    whisparr.findTagId(SKIP_TAG_LABEL),
    whisparr.findTagId(AUTO_TAG_LABEL),
    localStash.getRatings(),
    localStash.getOpinions(),
  ]);
  const local: LocalData = { at: Date.now(), sceneRatings, opinions: { performers: toOpinions(raw.performers), studios: toOpinions(raw.studios), types }, version: opinionsVersion(raw) };
  return decisionRows(movies, { skipTag, autoTag }, local, history).rows;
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
  /** Performers and studios with a rating or favourite in local Stash. */
  opinions: { performers: number; studios: number };
  auc?: number;
  ratingCorrelation?: number;
  /** AUC on the newest 20% of decisions, trained only on the older ones. */
  recentAuc?: number;
  /** Whether recentAuc was measured on decisions made in the app. */
  recentInApp?: boolean;
  /** Decisions made in the app, of all the adds and skips. */
  inApp: number;
  /** AUC of the scores shown when the latest decisions were made; absent with too few. */
  liveAuc?: number;
  /** Decisions behind liveAuc. */
  liveDecisions: number;
  thresholds?: ThresholdRow[];
  /** How much each input counts in the model (never negative), by input name. */
  weights?: Record<string, number>;
  /** Held-out scores of adds and skips in ten bands, to show how far apart they land. */
  histogram?: ScoreHistogram;
  /** Performers in your decisions whose looks are known. */
  looks: number;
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
  private counts = { adds: 0, skips: 0, removed: 0, rated: 0, inApp: 0, looks: 0, opinions: { performers: 0, studios: 0 } };
  private live: { auc?: number; n: number } = { n: 0 };
  private error?: string;
  private local: LocalData | null = null;
  private localLoading: Promise<void> | null = null;
  private localError?: string;
  private localFailedAt = 0;
  private opinions: Opinions = NO_OPINIONS;

  constructor(
    private readonly cfg: AppConfig,
    private readonly whisparr: WhisparrClient,
    private readonly localStash: LocalStashClient,
    /** When decisions were made in the app and what they scored (Whisparr only knows when each entry was created). */
    private readonly history: () => DecisionHistory = () => NO_HISTORY,
    /** Performers' looks from StashDB, cached in the app's database. */
    private readonly types?: PerformerTypes,
  ) {}

  /** What the scorer needs and doesn't have: it learns from decisions in Whisparr and opinions in local Stash. */
  private missingConnection(): string | null {
    const missing = [!isWhisparrConfigured(this.cfg) && "Whisparr", !isLocalStashConfigured(this.cfg) && "local Stash"].filter(Boolean);
    if (missing.length === 0) return null;
    const verb = missing.length > 1 ? "are" : "is";
    return `${missing.join(" and ")} ${verb} not configured`;
  }

  /**
   * Scene ratings and performer/studio opinions from local Stash, served stale while a refetch runs.
   * Throws until the first read succeeds; after that a failed refetch keeps the last ratings.
   */
  private async currentLocal(): Promise<LocalData> {
    const stale = !this.local || Date.now() - this.local.at > RATINGS_TTL_MS;
    const backingOff = !this.local && Date.now() - this.localFailedAt < LOCAL_RETRY_MS;
    if (stale && !backingOff && !this.localLoading) {
      this.localLoading = Promise.all([this.localStash.getRatings(), this.localStash.getOpinions()])
        .then(([sceneRatings, raw]) => {
          const opinions = { performers: toOpinions(raw.performers), studios: toOpinions(raw.studios) };
          this.local = { at: Date.now(), sceneRatings, opinions, version: opinionsVersion(raw) };
        })
        .catch((err: Error) => {
          console.warn("preference scorer: could not read local Stash ratings:", err.message);
          this.localError = err.message;
          this.localFailedAt = Date.now();
          if (this.local) this.local = { ...this.local, at: Date.now() };
        })
        .finally(() => (this.localLoading = null));
    }
    if (!this.local && this.localLoading) await this.localLoading;
    if (!this.local) throw new Error(`local Stash is not reachable (${this.localError ?? "no response"})`);
    return this.local;
  }

  /** Retrains only when the decisions in Whisparr changed (skip, undo, add, unmonitor, auto-add). */
  private async refresh(): Promise<void> {
    if (!this.cfg.preferenceScoring) return;
    if (this.missingConnection()) {
      // Without both connections there's nothing honest to score with, so scores disappear.
      this.model = null;
      this.trainedOn = "";
      this.local = null;
      return;
    }
    try {
      const [movies, skipTag, autoTag, local] = await Promise.all([
        this.whisparr.getMovies(),
        this.whisparr.findTagId(SKIP_TAG_LABEL),
        this.whisparr.findTagId(AUTO_TAG_LABEL),
        this.currentLocal(),
      ]);
      // Looks are fetched a few batches at a time in the background; the model retrains as they arrive.
      void this.types?.fill(movies.flatMap((m) => m.performerForeignIds ?? []), TYPE_FETCH_REQUESTS);
      this.opinions = { ...local.opinions, types: this.types?.cached() };
      const history = this.history();
      const { rows, signature, removed, labels } = decisionRows(movies, { skipTag, autoTag }, { ...local, opinions: this.opinions }, history);
      this.live = liveAuc(history.scores, labels);
      this.error = undefined;
      this.wanted = `opinions:${local.version},types:${this.types?.version ?? 0},${signature}`;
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
        inApp: rows.filter((r) => r.inApp).length,
        looks: new Set(rows.flatMap((r) => r.feats.filter((f) => f.t?.length).map((f) => f.k))).size,
        opinions: { performers: this.opinions.performers.size, studios: this.opinions.studios.size },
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

  /**
   * With `wait: false` and a model already trained, answers from the current model and refreshes in the
   * background, so a cold Whisparr movie list doesn't hold up the settings page. Counts may lag one refresh.
   */
  async status({ wait = true }: { wait?: boolean } = {}): Promise<PreferenceStatus> {
    const enabled = !!this.cfg.preferenceScoring;
    const autoAddMinScore = this.cfg.autoAddMinScore ?? null;
    const sortPages = !!this.cfg.preferenceSortPages;
    const live = { liveAuc: round2(this.live.auc), liveDecisions: this.live.n };
    if (!enabled) return { enabled, state: "off", ...this.counts, ...live, autoAddMinScore, sortPages };
    const missing = this.missingConnection();
    if (missing) return { enabled, state: "unavailable", adds: 0, skips: 0, removed: 0, rated: 0, inApp: 0, looks: 0, liveDecisions: 0, opinions: { performers: 0, studios: 0 }, autoAddMinScore, sortPages, error: missing };
    if (wait || !this.model) await this.refresh();
    else void this.refresh();
    const liveNow = { liveAuc: round2(this.live.auc), liveDecisions: this.live.n };
    if (this.error && !this.model) return { enabled, state: "unavailable", ...this.counts, ...liveNow, autoAddMinScore, sortPages, error: this.error };
    if (!this.model) return { enabled, state: this.training ? "training" : "not-enough-data", ...this.counts, ...liveNow, autoAddMinScore, sortPages };
    const m = this.model;
    return { enabled, state: "ready", ...this.counts, ...liveNow, auc: round2(m.auc), ratingCorrelation: round2(m.ratingCorrelation), recentAuc: round2(m.recentAuc), recentInApp: m.recentInApp, thresholds: m.thresholds, weights: Object.fromEntries([...m.beta].map(([k, v]) => [k, round2(v)!])), histogram: m.histogram, autoAddMinScore, sortPages };
  }

  /** Names the current model, so a logged score says which model gave it; null without one. */
  modelId(): string | null {
    return this.model ? (hashOf(0, this.trainedOn) >>> 0).toString(36) : null;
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
  async score(scene: Pick<Scene, "studio" | "performers" | "release_date">): Promise<ScenePreference | null> {
    await this.refresh();
    return this.model ? scoreFeatures(this.model, sceneFeatures(scene, this.opinions)) : null;
  }

  /**
   * The scenes ordered by score, highest first; unscored ones last, ties kept in their order.
   * Null without a model, so callers keep StashDB's order and can try again later.
   */
  async rankAll(scenes: Scene[]): Promise<Scene[] | null> {
    if (!this.cfg.preferenceScoring) return null;
    this.types?.remember(scenes);
    await this.refresh();
    const model = this.model;
    if (!model) return null;
    const score = new Map(scenes.map((s) => [s.id, scoreFeatures(model, sceneFeatures(s, this.opinions))?.score ?? -1]));
    return [...scenes].sort((a, b) => score.get(b.id)! - score.get(a.id)!);
  }

  /** Returns copies with `preference` set; never mutates scenes held in feed caches. */
  async annotate<T extends { scenes: Scene[] }>(result: T): Promise<T> {
    if (!this.cfg.preferenceScoring) return result;
    this.types?.remember(result.scenes);
    await this.refresh();
    const model = this.model;
    if (!model) return result;
    const scenes = result.scenes.map((s) => {
      const preference = scoreFeatures(model, sceneFeatures(s, this.opinions));
      return preference ? { ...s, preference } : s;
    });
    if (this.cfg.preferenceSortPages) {
      scenes.sort((a, b) => (b.preference?.score ?? -1) - (a.preference?.score ?? -1));
    }
    return { ...result, scenes };
  }
}

const ex = (keys: (string | Partial<Input> & { k: string })[], y: 0 | 1, rating?: number): Example => ({
  feats: keys.map((k) => (typeof k === "string" ? { k, g: k.startsWith("s:") ? ("studio" as const) : ("performers" as const) } : { g: "performers" as const, ...k })),
  y,
  rating,
});

/** Noisy but learnable decisions: real ones are never perfectly separable, which would make calibration infinitely steep. */
function sampleRows(): Example[] {
  const rows: Example[] = [];
  for (let i = 0; i < 70; i++) {
    const flip = i % 7 === 0;
    // At a studio added half the time, the performer decides.
    rows.push(
      ex(["s:liked", `p:a${i % 5}`], flip ? 0 : 1),
      ex(["s:disliked", `p:b${i % 5}`], flip ? 1 : 0),
      ex(["s:common", i % 2 ? "p:good" : "p:bad"], (i % 2 === 1) !== flip ? 1 : 0),
    );
  }
  return rows;
}

const f = (...keys: string[]): Feature[] => keys.map((k) => ({ k, n: k.slice(2), g: k.startsWith("s:") ? "studio" : "performers" }));

function checkScoring(rows: Example[], model: TrainedModel): void {
  const liked = scoreFeatures(model, f("s:liked"))!;
  const disliked = scoreFeatures(model, f("s:disliked"))!;
  const common = scoreFeatures(model, f("s:common"))!;
  assert.ok(liked.score > 60, `liked should score above 60, got ${liked.score}`);
  assert.ok(disliked.score < 40, `disliked should score below 40, got ${disliked.score}`);
  assert.ok(Math.abs(common.score - 50) <= 10, `a studio added half the time should be near 50, got ${common.score}`);
  assert.deepEqual(liked.reasons, ["liked"]);
  assert.deepEqual(disliked.reasons, ["disliked"]);
  assert.equal(scoreFeatures(model, f("p:never-seen")), null);
  const mixed = scoreFeatures(model, f("s:liked", "p:bad", "p:never-seen"))!;
  assert.deepEqual(
    mixed.factors.map((x) => [x.name, Math.sign(x.points)]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [["bad", -1], ["liked", 1]],
    "the breakdown shows what pulled each way",
  );
  const total = mixed.factors.reduce((a, x) => a + x.points, 0);
  assert.ok(Math.abs(mixed.baseline + total - mixed.score) <= mixed.factors.length, `shares add up to the score: ${mixed.baseline} + ${total} vs ${mixed.score}`);
  assert.deepEqual(mixed.unknown, [{ kind: "performer", name: "never-seen" }]);
  assert.equal(mixed.factors.find((x) => x.name === "liked")!.adds, 60, "evidence counts the adds behind a factor");
  assert.ok(model.auc > 0.7, `noisy but learnable data should give a high AUC, got ${model.auc}`);
  assert.deepEqual(train(rows)!.w, model.w, "training is deterministic");
  assert.equal(train(rows.slice(0, 30)), null, "too few examples gives no model");
  for (const [g, b] of model.beta) assert.ok(b >= 0, `input weights are never negative (${g}: ${b})`);

  assert.equal(model.ratingCorrelation, undefined, "no ratings, no correlation");
}

function checkSmoothing(): void {
  // A performer on 2 adds and no skips says little; one on 40 adds and no skips says a lot.
  const sparse: Example[] = [];
  for (let i = 0; i < 40; i++) sparse.push(ex(["p:strong", "s:x"], 1));
  for (let i = 0; i < 2; i++) sparse.push(ex(["p:rare", "s:x"], 1));
  for (let i = 0; i < 40; i++) sparse.push(ex(["s:x"], i % 4 === 0 ? 1 : 0));
  const sw = smoothedWeights(sparse, sparse.map(() => 1));
  assert.ok(sw.get("p:rare")! < sw.get("p:strong")! / 3, `a 2-0 performer weighs far less than a 40-0 one (${sw.get("p:rare")} vs ${sw.get("p:strong")})`);

}

function checkOpinions(): void {
  // Ratings and favourites: decisions only separate by how much the user rates the performer.
  const opinionated: Example[] = [];
  for (let i = 0; i < 120; i++) {
    const r = ((i * 37) % 101) / 100 - 0.5;
    opinionated.push(ex([{ k: `p:x${i}`, r }], (r > 0) !== (i % 6 === 0) ? 1 : 0));
  }
  for (let i = 0; i < 30; i++) opinionated.push(ex([{ k: `p:fav${i}`, favorite: true }], i % 10 === 0 ? 0 : 1));
  const om = train(opinionated)!;
  assert.ok((om.beta.get("performerRating") ?? 0) > 0.5, `ratings carry the decision, got weight ${om.beta.get("performerRating")}`);
  assert.ok((om.beta.get("performerFavorite") ?? 0) > 0, "favourites count");
  assert.ok(om.auc > 0.75, `new performers with ratings are scored from the ratings, got AUC ${om.auc}`);
  const topRated = scoreFeatures(om, [{ k: "p:new", n: "New", g: "performers", r: 0.5, rating: 95 }])!;
  const lowRated = scoreFeatures(om, [{ k: "p:new2", n: "New2", g: "performers", r: -0.5, rating: 60 }])!;
  assert.ok(topRated.score > 60 && lowRated.score < 40, `a performer rated top scores high, bottom low (${topRated.score}, ${lowRated.score})`);
  assert.equal(topRated.factors[0].rating, 95, "the breakdown shows the rating");
  assert.equal(scoreFeatures(om, [{ k: "p:unrated", n: "U", g: "performers" }]), null, "unrated and undecided is unknown, not bad");

  assert.deepEqual([...rankRatings(new Map([["a", 60], ["b", 90], ["c", 90]]))], [["a", -0.5], ["b", 0.25], ["c", 0.25]]);

}

function checkLabels(): void {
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

}

function checkThresholds(model: TrainedModel): void {
  const h = model.histogram;
  assert.equal(h.adds.reduce((a, b) => a + b, 0), model.adds, "every held-out add is in the histogram");
  assert.equal(h.skips.reduce((a, b) => a + b, 0), model.skips);
  const mean = (xs: number[]) => xs.reduce((a, x, i) => a + x * i, 0) / xs.reduce((a, b) => a + b, 0);
  assert.ok(mean(h.adds) > mean(h.skips), "adds land higher than skips");
  const t = model.thresholds;
  assert.equal(t.length, 10);
  for (let i = 1; i < t.length; i++) {
    assert.ok(t[i].recall <= t[i - 1].recall, "recall falls as the threshold rises");
  }
  assert.ok(t.at(-1)!.precision >= t[0].precision, "a high threshold is at least as precise as a low one");

  assert.equal(auc([{ s: 1, y: 1 }, { s: 0, y: 0 }]), 1);
  assert.equal(auc([{ s: 0, y: 1 }, { s: 0, y: 0 }]), 0.5);

}

function checkRatings(): void {
  assert.deepEqual(
    ratingWeights([ex([], 1, 90), ex([], 1, 60), ex([], 1, 90), ex([], 1), ex([], 0)]),
    [1.25, 0.5, 1.25, 1, 1],
    "ratings weigh 0.5-1.5 by rank among rated adds, ties shared; unrated adds and skips weigh 1",
  );
  // Same adds and skips; only the scene ratings say which of the two liked performers is liked more.
  const rated: Example[] = [];
  for (let i = 0; i < 60; i++) {
    rated.push(ex(["p:loved", "s:shared"], 1, 95), ex(["p:meh", "s:shared"], 1, 60), ex(["p:loved", "p:meh", "s:other"], 0), ex(["s:other"], 0));
  }
  const rm = train(rated)!;
  assert.ok(rm.w.get("p:loved")! > rm.w.get("p:meh")!, "a highly rated add pulls its performers up more than a low-rated one");
  assert.ok((rm.ratingCorrelation ?? 0) > 0.5, `scores should track ratings on held-out adds, got ${rm.ratingCorrelation}`);
  assert.equal(spearman([1, 2, 3], [10, 20, 30]), 1);
  assert.equal(spearman([1, 2, 3], [30, 20, 10]), -1);

}

function checkRecent(rows: Example[]): void {
  // The newest decisions are scored by a model that only saw the older ones.
  const day = (i: number) => new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString();
  const dated = rows.map((r, i) => ({ ...r, at: day(i) }));
  const recent = recentAuc(dated);
  assert.ok((recent?.auc ?? 0) > 0.7, `the same taste over time predicts the newest decisions, got ${recent?.auc}`);
  assert.equal(recent?.inApp, false, "no decisions made in the app: tested on all dated ones");
  const changed = dated.map((r, i) => (i >= dated.length * 0.8 && !r.feats.some((f) => f.k === "s:common") ? { ...r, y: (1 - r.y) as 0 | 1 } : r));
  assert.ok((recentAuc(changed)?.auc ?? 1) < 0.5, `a change of taste shows up as a low recent AUC, got ${recentAuc(changed)?.auc}`);
  assert.equal(recentAuc(rows), undefined, "undated decisions can't be split by time");

  // In-app decisions are the test set once there are enough; here only they changed taste.
  const inApp = dated.map((r, i) => (i >= dated.length * 0.2 ? { ...r, inApp: true, y: (i >= dated.length * 0.8 ? 1 - r.y : r.y) as 0 | 1 } : r));
  const fromApp = recentAuc(inApp);
  assert.equal(fromApp?.inApp, true, "enough in-app decisions: tested on them");
  assert.ok((fromApp?.auc ?? 1) < 0.5, `tested on the newest in-app decisions, got ${fromApp?.auc}`);

  const labels = new Map<string, 0 | 1>([...new Array(30).keys()].map((i) => [`s${i}`, (i % 2) as 0 | 1]));
  const seen = (flip: boolean) => [...labels].map(([stashId, y]) => ({ stashId, score: (y === 1) !== flip ? 80 : 20, at: "" }));
  assert.equal(liveAuc(seen(false), labels).auc, 1, "scores shown match what was decided");
  assert.equal(liveAuc(seen(true), labels).auc, 0);
  assert.deepEqual(liveAuc(seen(false).slice(0, 15), labels), { auc: undefined, n: 15 }, "too few decisions per label");
  assert.equal(liveAuc([{ stashId: "gone", score: 50, at: "" }], labels).n, 0, "scenes no longer decided don't count");

}

function checkFeatures(): void {
  const pat: PerformerAttributes = { id: "P", gender: "FEMALE", birth_date: "2000-01-01", ethnicity: null, hair_color: "RED", eye_color: null, height: null, cup_size: null, breast_type: null, tattoos: null, piercings: null };
  const ops: Opinions = { performers: new Map([["P", { r: 0.4, rating: 90, favorite: true }]]), studios: new Map([["S", { r: -0.1, rating: 70, favorite: false }]]), types: new Map([["P", pat]]) };
  const fromMovie = movieFeatures({ id: 1, monitored: true, hasFile: false, studioForeignId: "S", studioTitle: "Studio", performerForeignIds: ["P", "Q"], performerNames: ["Pat", "Quinn"], genres: ["VR"], releaseDate: "2024-06-01T00:00:00Z" }, ops);
  const fromScene = sceneFeatures(
    {
      studio: { id: "S", name: "Studio" },
      release_date: "2024-06-01",
      performers: [{ performer: { ...pat, name: "Pat" }, as: null }, { performer: { id: "Q", name: "Quinn", gender: null }, as: null }],
    },
    { ...ops, types: new Map() },
  );
  assert.deepEqual(fromMovie.find((x) => x.n === "Pat")!.t, ["a:FEMALE:hair=RED", "a:FEMALE:age=22-25"], "looks and age in the scene");
  assert.deepEqual(fromMovie, fromScene, "Whisparr and StashDB scenes map to the same features, ratings and favourites");
  assert.deepEqual(fromMovie.map((x) => [x.n, x.rating, x.favorite]), [["Studio", 70, undefined], ["Pat", 90, true], ["Quinn", undefined, undefined]], "tags are not used");
}

function checkTypes(): void {
  // Every performer is new, so only their looks say anything: blondes are added, redheads skipped.
  const look = (hair: string) => [`a:FEMALE:hair=${hair}`, "a:FEMALE:ethnicity=X"];
  const rows: Example[] = [];
  for (let i = 0; i < 120; i++) {
    const blonde = i % 2 === 0;
    const flip = i % 9 === 0;
    rows.push({ feats: [{ k: `p:n${i}`, g: "performers", t: look(blonde ? "BLONDE" : "RED") }], y: blonde !== flip ? 1 : 0 });
  }
  const m = train(rows)!;
  assert.ok((m.beta.get(TYPE_INPUT) ?? 0) > 0.3, `looks carry the decision, got weight ${m.beta.get(TYPE_INPUT)}`);
  assert.ok(m.auc > 0.75, `new faces are scored by their looks, got AUC ${m.auc}`);
  const blonde = scoreFeatures(m, [{ k: "p:new1", n: "New1", g: "performers", t: look("BLONDE") }])!;
  const red = scoreFeatures(m, [{ k: "p:new2", n: "New2", g: "performers", t: look("RED") }])!;
  assert.ok(blonde.score > 60 && red.score < 40, `your type scores high, not your type low (${blonde.score}, ${red.score})`);
  assert.equal(blonde.factors[0].looks, true, "the breakdown says it's only their looks");
  assert.deepEqual(blonde.unknown, [], "a new face with known looks isn't unknown");
  assert.equal(scoreFeatures(m, [{ k: "p:new3", n: "New3", g: "performers", t: ["a:MALE:hair=GREY"] }]), null, "looks never seen say nothing");

  const off = train(rows, { attributes: false })!;
  assert.ok(Math.abs(off.auc - 0.5) < 0.05, `without looks new faces can't be told apart, got AUC ${off.auc}`);
  const sub = train(rows, { subset: (r) => r.feats[0].t![0].endsWith("BLONDE") })!;
  assert.ok(sub.subsetAuc !== undefined, "the eval script can measure a subset");
}

function demo(): void {
  const rows = sampleRows();
  const model = train(rows)!;
  checkScoring(rows, model);
  checkSmoothing();
  checkOpinions();
  checkLabels();
  checkThresholds(model);
  checkRatings();
  checkRecent(rows);
  checkFeatures();
  checkTypes();
  console.log("preferenceScorer.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  demo();
}
