import { strict as assert } from "node:assert";
import { db } from "./db.js";
import { isWhisparrConfigured, type AppConfig } from "./config.js";
import type { StashDBClient } from "./stashdbClient.js";
import { SKIP_TAG_LABEL, AUTO_TAG_LABEL, type WhisparrClient } from "./whisparrClient.js";
import { labelMovie } from "./preferenceScorer.js";

/**
 * Tags the user keeps skipping and hardly ever keeps, offered for the global exclude list.
 * Only clear outliers: the user keeps most of what they decide on, and the feed is newer and more
 * thoroughly tagged than the library, so a tag a bit below the usual rate means nothing.
 */
const MIN_SKIPS = 8;
const MAX_KEPT_SHARE = 0.3;
/** Only the clearest ones, so the list stays short enough to act on; dismissing one brings up the next. */
const MAX_SUGGESTIONS = 20;
/** Pseudo-decisions at the user's usual add rate, so 0 kept of 10 doesn't outrank 16 kept of 124. */
const SMOOTHING = 5;

export interface ExcludeSuggestion {
  name: string;
  adds: number;
  skips: number;
}

function pickSuggestions(counts: Map<string, { name: string; adds: number; skips: number }>, ignore: Set<string>, addRate: number): ExcludeSuggestion[] {
  const strength = (c: ExcludeSuggestion) => Math.log((c.adds + SMOOTHING * addRate) / (c.skips + SMOOTHING * (1 - addRate)));
  return [...counts.entries()]
    .filter(([key, c]) => !ignore.has(key) && c.skips >= MIN_SKIPS && c.adds / (c.adds + c.skips) <= MAX_KEPT_SHARE)
    .map(([, c]) => ({ name: c.name, adds: c.adds, skips: c.skips }))
    .sort((a, b) => strength(a) - strength(b))
    .slice(0, MAX_SUGGESTIONS);
}

/** Tag ids the subscribed filters search for: their scenes fill the feed, so their tags are in many skips by design. */
function subscribedTagIds(): string[] {
  const rows = db.prepare("SELECT filter FROM filters WHERE watched = 1").all() as { filter: string }[];
  return rows.flatMap((r) => String((JSON.parse(r.filter) as { tags?: string }).tags ?? "").split(",")).filter(Boolean);
}

export async function excludeSuggestions(cfg: AppConfig, deps: { whisparr: WhisparrClient; stashdb: StashDBClient }): Promise<ExcludeSuggestion[]> {
  if (!isWhisparrConfigured(cfg)) return [];
  const [movies, skipTag, autoTag, subscribed] = await Promise.all([
    deps.whisparr.getMovies(),
    deps.whisparr.findTagId(SKIP_TAG_LABEL),
    deps.whisparr.findTagId(AUTO_TAG_LABEL),
    deps.stashdb.findTagsByIds(subscribedTagIds()).catch(() => []),
  ]);
  const counts = new Map<string, { name: string; adds: number; skips: number }>();
  let adds = 0;
  let decisions = 0;
  for (const m of movies) {
    const y = labelMovie(m, skipTag, autoTag);
    if (y === null) continue;
    decisions++;
    adds += y;
    for (const name of new Set(m.genres ?? [])) {
      const c = counts.get(name.toLowerCase()) ?? { name, adds: 0, skips: 0 };
      if (y === 1) c.adds++;
      else c.skips++;
      counts.set(name.toLowerCase(), c);
    }
  }
  const ignore = new Set<string>([
    ...(db.prepare("SELECT name FROM global_exclude_tags").all() as { name: string }[]).map((r) => r.name.toLowerCase()),
    ...(db.prepare("SELECT name FROM dismissed_exclude_suggestions").all() as { name: string }[]).map((r) => r.name),
    ...subscribed.map((t) => t.name.toLowerCase()),
  ]);
  return pickSuggestions(counts, ignore, decisions ? adds / decisions : 0.5);
}

export function dismissSuggestion(name: string): void {
  db.prepare("INSERT OR IGNORE INTO dismissed_exclude_suggestions (name, dismissed_at) VALUES (?, ?)").run(name.toLowerCase(), new Date().toISOString());
}

/** The StashDB tag a suggested name refers to; exclusion works on ids, but Whisparr only keeps names. */
export async function resolveTag(stashdb: StashDBClient, name: string): Promise<{ id: string; name: string } | null> {
  const matches = await stashdb.findTags(name);
  return matches.find((t) => t.name.toLowerCase() === name.toLowerCase()) ?? null;
}

function demo(): void {
  const c = (adds: number, skips: number, name = "x") => ({ name, adds, skips });
  const counts = new Map([
    ["step dad", c(6, 23, "Step Dad")],
    ["submissive", c(2, 17, "Submissive")],
    ["doggy style", c(377, 127, "Doggy Style")],
    ["hat", c(2, 7, "Hat")],
    ["adorable", c(3, 45, "Adorable")],
    ["taboo", c(46, 55, "Taboo")],
  ]);
  counts.set("rubbing", c(16, 108, "Rubbing"));
  counts.set("hospital", c(0, 10, "Hospital"));
  assert.deepEqual(
    pickSuggestions(counts, new Set(["adorable"]), 0.56).map((s) => s.name),
    ["Rubbing", "Hospital", "Submissive", "Step Dad"],
    "only clear outliers with enough skips, strongest evidence first; ignored names never come back",
  );
  const many = new Map(Array.from({ length: 40 }, (_, i) => [`t${i}`, c(0, 10 + i, `T${i}`)]));
  assert.equal(pickSuggestions(many, new Set(), 0.5).length, 20, "at most 20 at a time");
  console.log("excludeSuggestions.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  demo();
}
