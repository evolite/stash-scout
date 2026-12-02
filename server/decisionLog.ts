import type { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SkipUndo } from "./whisparrClient.js";

/**
 * Every decision made in the app, with the score the scene had at that moment. Whisparr stays the
 * source of truth for what a scene's decision is; this log adds when it was made and what the scorer
 * said, so the scorer can be measured on real decisions instead of on old library imports. A skip's
 * row also keeps what the skip changed in Whisparr, so undo can put it back exactly.
 */
export type Decision = "add" | "skip" | "auto-add" | "remove" | "undo-skip";

const DECISIONS: ReadonlySet<Decision> = new Set(["add", "skip", "auto-add", "remove", "undo-skip"]);

export function isScore(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;
}

const flag = (v: boolean | undefined) => (v === undefined ? null : Number(v));

export function logDecision(
  db: DatabaseSync,
  e: { stashId: string; decision: Decision; score?: unknown; model?: string | null; at?: string; undo?: Partial<SkipUndo> },
): void {
  assert.ok(DECISIONS.has(e.decision));
  const score = isScore(e.score) ? e.score : null;
  db.prepare("INSERT INTO decision_log (stash_id, decision, at, score, model, created, was_monitored) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    e.stashId,
    e.decision,
    e.at ?? new Date().toISOString(),
    score,
    score === null ? null : (e.model ?? null),
    flag(e.undo?.created),
    flag(e.undo?.wasMonitored),
  );
}

interface Row {
  id: number;
  stash_id: string;
  decision: Decision;
  at: string;
  score: number | null;
  created: number | null;
  was_monitored: number | null;
}

/** The newest entry for each scene, newest first: by when it was made, rows logged later breaking ties. */
function latestPerScene(db: DatabaseSync): Row[] {
  return db
    .prepare(
      `SELECT id, stash_id, decision, at, score, created, was_monitored FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY stash_id ORDER BY at DESC, id DESC) AS n FROM decision_log
       ) WHERE n = 1
       ORDER BY at DESC, id DESC`,
    )
    .all() as unknown as Row[];
}

export interface CurrentSkip {
  stashId: string;
  at: string;
  undo: Partial<SkipUndo>;
}

/** Scenes whose current decision is a skip, newest first, with what undo needs. */
export function currentSkips(db: DatabaseSync): CurrentSkip[] {
  return latestPerScene(db)
    .filter((r) => r.decision === "skip")
    .map((r) => ({
      stashId: r.stash_id,
      at: r.at,
      undo: { ...(r.created === null ? {} : { created: r.created === 1 }), ...(r.was_monitored === null ? {} : { wasMonitored: r.was_monitored === 1 }) },
    }));
}

/** Fills in what a parked skip changed once it reaches Whisparr. */
export function recordSkipUndo(db: DatabaseSync, stashId: string, undo: SkipUndo): void {
  const row = latestPerScene(db).find((r) => r.stash_id === stashId && r.decision === "skip");
  if (row) db.prepare("UPDATE decision_log SET created = ?, was_monitored = ? WHERE id = ?").run(flag(undo.created), flag(undo.wasMonitored), row.id);
}

/** When each scene's current decision was made in the app, by StashDB id. Undone skips have none. */
export function decisionDates(db: DatabaseSync): Map<string, string> {
  return new Map(latestPerScene(db).flatMap((r) => (r.decision === "undo-skip" ? [] : [[r.stash_id, r.at] as [string, string]])));
}

export interface LoggedScore {
  stashId: string;
  score: number;
  at: string;
}

/** The score each scene had when its current decision was made, newest first, at most `limit`. */
export function loggedScores(db: DatabaseSync, limit = 300): LoggedScore[] {
  return latestPerScene(db)
    .filter((r) => r.decision !== "undo-skip" && r.score !== null)
    .slice(0, limit)
    .map((r) => ({ stashId: r.stash_id, score: r.score!, at: r.at }));
}

async function demo(): Promise<void> {
  const { openDb } = await import("./db.js");
  const tmp = mkdtempSync(path.join(tmpdir(), "stash-scout-decision-log-"));
  const db = openDb(tmp);
  logDecision(db, { stashId: "a", decision: "skip", score: 20, model: "m1", at: "2026-01-01T00:00:00Z" });
  logDecision(db, { stashId: "a", decision: "undo-skip", at: "2026-01-02T00:00:00Z" });
  logDecision(db, { stashId: "b", decision: "add", score: 80, model: "m1", at: "2026-01-03T00:00:00Z" });
  logDecision(db, { stashId: "b", decision: "remove", score: 75, model: "m2", at: "2026-01-04T00:00:00Z" });
  logDecision(db, { stashId: "c", decision: "add", score: "90", at: "2026-01-05T00:00:00Z" });
  logDecision(db, { stashId: "d", decision: "skip", score: 101, at: "2026-01-06T00:00:00Z" });

  assert.deepEqual([...decisionDates(db)].sort((a, b) => a[0].localeCompare(b[0])), [["b", "2026-01-04T00:00:00Z"], ["c", "2026-01-05T00:00:00Z"], ["d", "2026-01-06T00:00:00Z"]], "an undone skip has no date");
  assert.deepEqual(loggedScores(db), [{ stashId: "b", score: 75, at: "2026-01-04T00:00:00Z" }], "only valid scores of current decisions count");
  assert.equal((db.prepare("SELECT model FROM decision_log WHERE stash_id = 'c'").get() as { model: string | null }).model, null, "no score, no model");
  assert.throws(() => logDecision(db, { stashId: "x", decision: "nope" as Decision }));

  logDecision(db, { stashId: "e", decision: "skip", at: "2026-01-08T00:00:00Z", undo: { created: true, wasMonitored: false } });
  logDecision(db, { stashId: "e", decision: "add", at: "2026-01-07T00:00:00Z" });
  logDecision(db, { stashId: "f", decision: "skip", at: "2026-01-09T00:00:00Z" });
  assert.deepEqual(
    currentSkips(db).map((x) => [x.stashId, x.undo]),
    [["f", {}], ["e", { created: true, wasMonitored: false }], ["d", {}]],
    "the latest decision is by time, not by when it was logged; unknown undo info stays unknown",
  );
  recordSkipUndo(db, "f", { created: false, wasMonitored: true });
  assert.deepEqual(currentSkips(db)[0].undo, { created: false, wasMonitored: true });
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log("decisionLog.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await demo();
}
