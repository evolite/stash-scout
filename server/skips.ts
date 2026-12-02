import type { DatabaseSync } from "node:sqlite";
import type { AppConfig } from "./config.js";
import { isWhisparrConfigured } from "./config.js";
import { WhisparrError, type WhisparrClient } from "./whisparrClient.js";

/** Whisparr rejects scenes its metadata doesn't know yet (e.g. brand-new releases). */
function isUnknownToWhisparr(err: unknown): boolean {
  return err instanceof WhisparrError && err.status === 400 && /not found/i.test(err.body);
}

/** Skips a scene in Whisparr and logs what undo needs. */
export async function skipScene(db: DatabaseSync, whisparr: WhisparrClient, stashId: string, at = new Date().toISOString()): Promise<void> {
  let result: { movieId: number; created: boolean };
  try {
    result = await whisparr.skipScene(stashId);
  } catch (err) {
    if (!isUnknownToWhisparr(err)) throw err;
    // Parked locally; migrateLegacySkips moves it into Whisparr once Whisparr knows the scene.
    db.prepare("INSERT OR IGNORE INTO ignored_scenes (id, ignored_at) VALUES (?, ?)").run(stashId, at);
    return;
  }
  const { movieId, created } = result;
  db.prepare(
    "INSERT INTO skip_log (stash_id, movie_id, created, skipped_at) VALUES (?, ?, ?, ?) ON CONFLICT(stash_id) DO UPDATE SET movie_id = excluded.movie_id, skipped_at = excluded.skipped_at",
  ).run(stashId, movieId, created ? 1 : 0, at);
}

/**
 * When each skip was made, by StashDB id. Whisparr only knows when its entry was created, which for
 * migrated skips is the day of the migration; skip_log and the migration's rollback copy keep the real date.
 */
export function skipDates(db: DatabaseSync): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of db.prepare("SELECT id, ignored_at FROM ignored_scenes_migrated").all() as { id: string; ignored_at: string }[]) out.set(r.id, r.ignored_at);
  for (const r of db.prepare("SELECT stash_id, skipped_at FROM skip_log").all() as { stash_id: string; skipped_at: string }[]) out.set(r.stash_id, r.skipped_at);
  return out;
}

/** Undoes the most recent skip that is still in effect. Returns its StashDB id, or null. */
export async function undoLatestSkip(db: DatabaseSync, whisparr: WhisparrClient): Promise<string | null> {
  const parked = db.prepare("SELECT id, ignored_at FROM ignored_scenes ORDER BY ignored_at DESC LIMIT 1").get() as
    | { id: string; ignored_at: string }
    | undefined;
  const rows = db.prepare("SELECT stash_id, movie_id, created, skipped_at FROM skip_log ORDER BY skipped_at DESC").all() as {
    stash_id: string;
    movie_id: number;
    created: number;
    skipped_at: string;
  }[];
  for (const row of rows) {
    if (parked && parked.ignored_at > row.skipped_at) break;
    const undone = await whisparr.unskipScene(row.movie_id, !!row.created);
    db.prepare("DELETE FROM skip_log WHERE stash_id = ?").run(row.stash_id);
    if (undone) return row.stash_id;
  }
  if (parked) {
    db.prepare("DELETE FROM ignored_scenes WHERE id = ?").run(parked.id);
    return parked.id;
  }
  return null;
}

/** Skips not yet moved to Whisparr, so they stay hidden while the migration runs. */
function legacyIgnoredIds(db: DatabaseSync): string[] {
  return (db.prepare("SELECT id FROM ignored_scenes").all() as { id: string }[]).map((r) => r.id);
}

export async function getSkippedIds(db: DatabaseSync, cfg: AppConfig, whisparr: WhisparrClient): Promise<Set<string>> {
  const ids = isWhisparrConfigured(cfg) ? await whisparr.listSkippedStashIds().catch(() => new Set<string>()) : new Set<string>();
  for (const id of legacyIgnoredIds(db)) ids.add(id);
  return ids;
}

/**
 * Moves skips from the old ignored_scenes table into Whisparr, one at a time. Each moved row is
 * copied to ignored_scenes_migrated for rollback; a row that fails stays put and is retried next start.
 */
export async function migrateLegacySkips(db: DatabaseSync, cfg: AppConfig, whisparr: WhisparrClient): Promise<void> {
  if (!isWhisparrConfigured(cfg) || !cfg.whisparrRootFolderPath || typeof cfg.whisparrQualityProfileId !== "number") return;
  const rows = db.prepare("SELECT id, ignored_at FROM ignored_scenes ORDER BY ignored_at").all() as { id: string; ignored_at: string }[];
  if (rows.length === 0) return;
  console.log(`skip migration: moving ${rows.length} skipped scenes to Whisparr`);
  let moved = 0;
  for (const row of rows) {
    try {
      await skipScene(db, whisparr, row.id, row.ignored_at); // NOSONAR
      db.exec("BEGIN");
      try {
        db.prepare("INSERT OR IGNORE INTO ignored_scenes_migrated (id, ignored_at, migrated_at) VALUES (?, ?, ?)").run(row.id, row.ignored_at, new Date().toISOString());
        db.prepare("DELETE FROM ignored_scenes WHERE id = ?").run(row.id);
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
      moved++;
    } catch (err) {
      console.warn(`skip migration: could not move ${row.id}:`, (err as Error).message);
    }
  }
  console.log(`skip migration: moved ${moved}/${rows.length}${moved < rows.length ? ", the rest are retried on next start" : ""}`);
}
