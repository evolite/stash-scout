/**
 * Dev-only: trains the Preference Scorer on the decisions it would use right now and prints how well
 * it does, to compare changes to the scorer on real data. Reads Whisparr and local Stash, writes nothing.
 * Refuses to run against anything but a localhost Whisparr, so it never touches production decisions.
 *
 *   npx tsx scripts/scorer-eval.ts
 */
import { loadInitialConfig } from "../server/settingsStore.js";
import { WhisparrClient } from "../server/whisparrClient.js";
import { LocalStashClient } from "../server/localStashClient.js";
import { collectRows, train, type Example, type TrainOptions } from "../server/preferenceScorer.js";
import { StashDBClient } from "../server/stashdbClient.js";
import { PerformerTypes } from "../server/performerAttributes.js";
import { db } from "../server/db.js";
import { skipDates } from "../server/skips.js";
import { decisionDates, loggedScores } from "../server/decisionLog.js";

const cfg = await loadInitialConfig();
if (!cfg.whisparrBaseUrl || !/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(cfg.whisparrBaseUrl)) {
  console.error(`refusing to run: Whisparr is ${cfg.whisparrBaseUrl ?? "not set"}, not a local dev instance`);
  process.exit(1);
}
const whisparr = new WhisparrClient(cfg);
// Looks for every performer decided on (cached in the dev database; ~16 StashDB requests the first time).
const stashdb = new StashDBClient(cfg);
const types = new PerformerTypes(db, (ids) => stashdb.getPerformerAttributes(ids));
await types.fill((await whisparr.getMovies()).flatMap((m) => m.performerForeignIds ?? []), 1000);

const history = { skipDates: skipDates(db), decisionDates: decisionDates(db), scores: loggedScores(db) };
const rows = await collectRows(whisparr, new LocalStashClient(cfg), history, types.cached());

// "New faces": no performer with 3+ decisions, a rating or a favourite.
const seen = new Map<string, number>();
for (const r of rows) for (const k of new Set(r.feats.map((x) => x.k))) seen.set(k, (seen.get(k) ?? 0) + 1);
const newFaces = (r: Example) => r.feats.every((x) => x.g === "studio" || ((seen.get(x.k) ?? 0) <= 3 && x.r === undefined && !x.favorite));

const f = (x: number | undefined) => (x === undefined ? "-" : x.toFixed(3));
const count = (pred: (r: Example) => boolean, y: 0 | 1) => rows.filter((r) => r.y === y && pred(r)).length;
console.log(`decisions: ${count(() => true, 1)} adds, ${count(() => true, 0)} skips, ${rows.filter((r) => r.inApp).length} made in the app`);
console.log(`new faces only: ${count(newFaces, 1)} adds, ${count(newFaces, 0)} skips`);
const looks = (r: Example) => r.feats.some((x) => (x.t?.length ?? 0) > 0);
console.log(`with performer looks: ${count(looks, 1)} adds, ${count(looks, 0)} skips`);

// Imported library adds are older scenes and feed skips new releases, so anything that tracks the
// release date looks predictive. Decisions on scenes released in the last year are the fair test.
const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
const sameEra = (r: Example) => (r.released ?? "") >= yearAgo;
console.log(`released in the last year: ${count(sameEra, 1)} adds, ${count(sameEra, 0)} skips (new faces among them: ${count((r) => sameEra(r) && newFaces(r), 1)} adds, ${count((r) => sameEra(r) && newFaces(r), 0)} skips)`);

const variants: [string, TrainOptions][] = [
  ["all inputs", {}],
  ["no looks", { attributes: false }],
];
for (const [name, opts] of variants) {
  const model = train(rows, opts);
  if (!model) {
    console.log(`${name}: not enough data`);
    continue;
  }
  const sub = (subset: (r: Example) => boolean) => f(train(rows, { ...opts, subset })?.subsetAuc);
  console.log(`\n${name}: auc ${f(model.auc)} · recent ${f(model.recentAuc)}${model.recentInApp ? " (in-app)" : ""} · rating corr ${f(model.ratingCorrelation)}`);
  console.log(`  new faces ${sub(newFaces)} · last year ${sub(sameEra)} · new faces in the last year ${sub((r) => sameEra(r) && newFaces(r))}`);
  console.log(`  weights: ${[...model.beta].map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}`);
}
process.exit(0);
