import type { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import type { AppConfig } from "./config.js";
import { isWhisparrConfigured } from "./config.js";
import { WhisparrError, type SkipUndo, type WhisparrClient } from "./whisparrClient.js";
import { currentSkips, logDecision, recordSkipUndo } from "./decisionLog.js";

/**
 * Skips live in Whisparr (an unmonitored entry with the scout-skip tag). The decision log keeps when
 * each one was made and what it changed in Whisparr, which is all undo needs to put a scene back
 * exactly as it was. Scenes Whisparr doesn't know yet are parked in ignored_scenes until it does.
 */

type Skipper = Pick<WhisparrClient, "skipScene" | "unskipScene">;

/** Whisparr rejects scenes its metadata doesn't know yet (e.g. brand-new releases). */
function isUnknownToWhisparr(err: unknown): boolean {
  return err instanceof WhisparrError && err.status === 400 && /not found/i.test(err.body);
}

/** Skips a scene in Whisparr and logs the decision with what undo needs. */
export async function skipScene(db: DatabaseSync, whisparr: Skipper, stashId: string, log: { score?: unknown; model?: string | null } = {}): Promise<void> {
  const at = new Date().toISOString();
  let undo: SkipUndo | undefined;
  try {
    undo = await whisparr.skipScene(stashId);
  } catch (err) {
    if (!isUnknownToWhisparr(err)) throw err;
    // Parked locally; migrateLegacySkips moves it into Whisparr once Whisparr knows the scene.
    db.prepare("INSERT OR IGNORE INTO ignored_scenes (id, ignored_at) VALUES (?, ?)").run(stashId, at);
  }
  logDecision(db, { stashId, decision: "skip", at, ...log, undo });
}

/**
 * Undoes the most recent skip that is still in effect: a parked one is just forgotten, otherwise
 * Whisparr is put back (see `WhisparrClient.unskipScene`). Skips Whisparr no longer has (changed
 * there by hand) are passed over. Returns the StashDB id of the restored scene, or null.
 */
export async function undoLatestSkip(db: DatabaseSync, whisparr: Skipper): Promise<string | null> {
  const parked = new Set((db.prepare("SELECT id FROM ignored_scenes").all() as { id: string }[]).map((r) => r.id));
  for (const skip of currentSkips(db)) {
    let undone = false;
    if (parked.has(skip.stashId)) {
      db.prepare("DELETE FROM ignored_scenes WHERE id = ?").run(skip.stashId);
      undone = true;
    } else {
      undone = await whisparr.unskipScene(skip.stashId, skip.undo); // NOSONAR: newest first, stop at the first one undone
    }
    if (undone) {
      logDecision(db, { stashId: skip.stashId, decision: "undo-skip" });
      return skip.stashId;
    }
  }
  return null;
}

/** Skips not yet moved to Whisparr, so they stay hidden while they wait. */
function parkedIds(db: DatabaseSync): string[] {
  return (db.prepare("SELECT id FROM ignored_scenes").all() as { id: string }[]).map((r) => r.id);
}

export async function getSkippedIds(db: DatabaseSync, cfg: AppConfig, whisparr: WhisparrClient): Promise<Set<string>> {
  const ids = isWhisparrConfigured(cfg) ? await whisparr.listSkippedStashIds().catch(() => new Set<string>()) : new Set<string>();
  for (const id of parkedIds(db)) ids.add(id);
  return ids;
}

/**
 * Moves parked skips into Whisparr, one at a time, and records what each one changed there. A row
 * that fails stays parked and is retried on the next start.
 */
export async function migrateLegacySkips(db: DatabaseSync, cfg: AppConfig, whisparr: Skipper): Promise<void> {
  if (!isWhisparrConfigured(cfg) || !cfg.whisparrRootFolderPath || typeof cfg.whisparrQualityProfileId !== "number") return;
  const ids = parkedIds(db);
  if (ids.length === 0) return;
  console.log(`skip migration: moving ${ids.length} skipped scenes to Whisparr`);
  let moved = 0;
  for (const id of ids) {
    try {
      const undo = await whisparr.skipScene(id); // NOSONAR: one at a time, so a failure only holds back its own row
      recordSkipUndo(db, id, undo);
      db.prepare("DELETE FROM ignored_scenes WHERE id = ?").run(id);
      moved++;
    } catch (err) {
      if (!isUnknownToWhisparr(err)) console.warn(`skip migration: could not move ${id}:`, (err as Error).message);
    }
  }
  console.log(`skip migration: moved ${moved}/${ids.length}${moved < ids.length ? ", the rest are retried on next start" : ""}`);
}

/** A Whisparr that keeps entries in memory, doing what the real client does to them. */
function fakeWhisparr() {
  const movies = new Map<string, { monitored: boolean; skipped: boolean; hasFile: boolean }>();
  const unknown = new Set<string>();
  const client: Skipper = {
    async skipScene(stashId) {
      await Promise.resolve();
      if (unknown.has(stashId)) throw new WhisparrError("not found", 400, "Scene not found");
      const m = movies.get(stashId);
      if (m) {
        const wasMonitored = m.monitored;
        Object.assign(m, { monitored: false, skipped: true });
        return { created: false, wasMonitored };
      }
      movies.set(stashId, { monitored: false, skipped: true, hasFile: false });
      return { created: true, wasMonitored: false };
    },
    async unskipScene(stashId, undo) {
      await Promise.resolve();
      const m = movies.get(stashId);
      if (!m?.skipped) return false;
      if (undo.created === true && !m.hasFile) movies.delete(stashId);
      else Object.assign(m, { skipped: false, monitored: undo.wasMonitored ?? m.monitored });
      return true;
    },
  };
  return { client, movies, unknown };
}

async function demo(): Promise<void> {
  const { openDb } = await import("./db.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const tmp = mkdtempSync(path.join(tmpdir(), "stash-scout-skips-"));
  const db = openDb(tmp);
  const w = fakeWhisparr();
  const before = () => JSON.stringify([...w.movies].sort(([a], [b]) => a.localeCompare(b)));
  const cfg = { whisparrBaseUrl: "https://whisparr.test", whisparrApiKey: "k", whisparrRootFolderPath: "/", whisparrQualityProfileId: 1 } as AppConfig;

  // Each kind of skip, undone, leaves Whisparr exactly as it was.
  w.movies.set("watching", { monitored: true, skipped: false, hasFile: false });
  w.movies.set("removed", { monitored: false, skipped: false, hasFile: false });
  const start = before();
  await skipScene(db, w.client, "new", { score: 20 });
  await skipScene(db, w.client, "watching");
  await skipScene(db, w.client, "removed");
  assert.equal(w.movies.get("watching")!.monitored, false, "skipping unmonitors");
  assert.equal(await undoLatestSkip(db, w.client), "removed");
  assert.equal(await undoLatestSkip(db, w.client), "watching");
  assert.equal(w.movies.get("watching")!.monitored, true, "undo monitors again what the skip unmonitored");
  assert.equal(await undoLatestSkip(db, w.client), "new");
  assert.ok(!w.movies.has("new"), "undo deletes the entry the skip created");
  assert.equal(before(), start, "every undo put Whisparr back as it was");
  assert.equal(await undoLatestSkip(db, w.client), null, "nothing left to undo");

  // A skip that was later added isn't undone; one changed in Whisparr by hand is passed over.
  await skipScene(db, w.client, "kept");
  logDecision(db, { stashId: "kept", decision: "add" });
  await skipScene(db, w.client, "older");
  await skipScene(db, w.client, "byhand");
  w.movies.get("byhand")!.skipped = false;
  assert.equal(await undoLatestSkip(db, w.client), "older");
  assert.equal(await undoLatestSkip(db, w.client), null);

  // Parked skips: undone straight away, or moved into Whisparr later with what undo needs.
  w.unknown.add("brandnew");
  await skipScene(db, w.client, "brandnew");
  assert.deepEqual(parkedIds(db), ["brandnew"]);
  assert.equal(await undoLatestSkip(db, w.client), "brandnew");
  assert.deepEqual(parkedIds(db), [], "undoing a parked skip unparks it");
  await skipScene(db, w.client, "brandnew");
  w.unknown.delete("brandnew");
  await migrateLegacySkips(db, cfg, w.client);
  assert.deepEqual(parkedIds(db), []);
  assert.ok(w.movies.get("brandnew")!.skipped, "moved into Whisparr");
  assert.equal(await undoLatestSkip(db, w.client), "brandnew");
  assert.ok(!w.movies.has("brandnew"), "and undone cleanly, since the move recorded that it created the entry");

  db.close();
  rmSync(tmp, { recursive: true, force: true });

  // Old databases: skip_log rows become decision log skips with their dates; the old tables go.
  const old = mkdtempSync(path.join(tmpdir(), "stash-scout-skips-old-"));
  const { DatabaseSync } = await import("node:sqlite");
  const raw = new DatabaseSync(path.join(old, "app.db"));
  raw.exec(`CREATE TABLE skip_log (stash_id TEXT PRIMARY KEY, movie_id INTEGER NOT NULL, created INTEGER NOT NULL, skipped_at TEXT NOT NULL);
    CREATE TABLE ignored_scenes_migrated (id TEXT PRIMARY KEY, ignored_at TEXT NOT NULL, migrated_at TEXT NOT NULL);
    CREATE TABLE decision_log (id INTEGER PRIMARY KEY AUTOINCREMENT, stash_id TEXT NOT NULL, decision TEXT NOT NULL, at TEXT NOT NULL, score INTEGER, model TEXT);
    INSERT INTO skip_log VALUES ('a', 1, 1, '2026-01-01T00:00:00Z'), ('b', 2, 0, '2026-02-01T00:00:00Z');
    INSERT INTO ignored_scenes_migrated VALUES ('a', '2026-01-01T00:00:00Z', '2026-03-01T00:00:00Z'), ('undone', '2025-12-01T00:00:00Z', '2026-03-01T00:00:00Z');
    INSERT INTO decision_log (stash_id, decision, at, score) VALUES ('b', 'skip', '2026-02-01T00:00:20Z', 40);`);
  raw.close();
  const migrated = openDb(old);
  const rows = migrated.prepare("SELECT stash_id, at, score, created FROM decision_log ORDER BY stash_id").all();
  assert.deepEqual(
    rows.map((r) => ({ ...r })),
    [
      { stash_id: "a", at: "2026-01-01T00:00:00Z", score: null, created: 1 },
      { stash_id: "b", at: "2026-02-01T00:00:20Z", score: 40, created: 0 },
    ],
    "skip_log rows carried over, one already logged filled in rather than doubled; undone skips not revived",
  );
  const tables = new Set((migrated.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
  assert.ok(!tables.has("skip_log") && !tables.has("ignored_scenes_migrated"), "old tables dropped");
  migrated.close();
  const again = openDb(old);
  assert.equal((again.prepare("SELECT count(*) AS c FROM decision_log").get() as { c: number }).c, 2, "running again changes nothing");
  again.close();
  rmSync(old, { recursive: true, force: true });
  console.log("skips.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await demo();
}
