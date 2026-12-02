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
import { collectRows, train } from "../server/preferenceScorer.js";
import { db } from "../server/db.js";
import { skipDates } from "../server/skips.js";
import { decisionDates, loggedScores } from "../server/decisionLog.js";

const cfg = await loadInitialConfig();
if (!cfg.whisparrBaseUrl || !/^https?:\/\/(localhost|127\.0\.0\.1)[:/]/.test(cfg.whisparrBaseUrl)) {
  console.error(`refusing to run: Whisparr is ${cfg.whisparrBaseUrl ?? "not set"}, not a local dev instance`);
  process.exit(1);
}
const rows = await collectRows(new WhisparrClient(cfg), new LocalStashClient(cfg), {
  skipDates: skipDates(db),
  decisionDates: decisionDates(db),
  scores: loggedScores(db),
});
const model = train(rows);
if (!model) {
  console.log(`not enough data (${rows.length} decisions)`);
  process.exit(0);
}
const f = (x: number | undefined) => (x === undefined ? "-" : x.toFixed(3));
console.log(`decisions: ${model.adds} adds, ${model.skips} skips, ${rows.filter((r) => r.inApp).length} made in the app`);
console.log(`auc ${f(model.auc)} · recent ${f(model.recentAuc)}${model.recentInApp ? " (in-app)" : ""} · rating correlation ${f(model.ratingCorrelation)}`);
console.log(`input weights: ${[...model.beta].map(([k, v]) => `${k} ${v.toFixed(2)}`).join(", ")}`);
process.exit(0);
