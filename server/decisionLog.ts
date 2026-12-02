import type { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Every decision made in the app, with the score the scene had at that moment. Whisparr stays the
 * source of truth for what a scene's decision is; this log adds when it was made and what the scorer
 * said, so the scorer can be measured on real decisions instead of on old library imports.
 */
export type Decision = "add" | "skip" | "auto-add" | "remove" | "undo-skip";

const DECISIONS: ReadonlySet<Decision> = new Set(["add", "skip", "auto-add", "remove", "undo-skip"]);

export function isScore(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 100;
}

export function logDecision(
  db: DatabaseSync,
  e: { stashId: string; decision: Decision; score?: unknown; model?: string | null; at?: string },
): void {
  assert.ok(DECISIONS.has(e.decision));
  const score = isScore(e.score) ? e.score : null;
  db.prepare("INSERT INTO decision_log (stash_id, decision, at, score, model) VALUES (?, ?, ?, ?, ?)").run(
    e.stashId,
    e.decision,
    e.at ?? new Date().toISOString(),
    score,
    score === null ? null : (e.model ?? null),
  );
}

interface Row {
  stash_id: string;
  decision: Decision;
  at: string;
  score: number | null;
}

/** The newest entry for each scene, newest first. */
function latestPerScene(db: DatabaseSync): Row[] {
  return db
    .prepare(
      `SELECT stash_id, decision, at, score FROM decision_log d
       WHERE id = (SELECT MAX(id) FROM decision_log WHERE stash_id = d.stash_id)
       ORDER BY at DESC, id DESC`,
    )
    .all() as unknown as Row[];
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
  db.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log("decisionLog.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await demo();
}
