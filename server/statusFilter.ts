import { isWhisparrConfigured, type AppConfig } from "./config.js";
import type { LocalStashClient } from "./localStashClient.js";
import type { WhisparrClient } from "./whisparrClient.js";
import type { Scene } from "../shared/types.js";
import { getSceneStatus } from "./stateMachine.js";
import { capMap } from "./cacheUtil.js";
import { STASHDB_CACHE_TTL_MS } from "./stashdbClient.js";
import { strict as assert } from "node:assert";

const ALREADY_ADDED_KINDS = new Set(["in-stash", "monitored", "previously-added", "downloading", "skipped"]);
const RAW_PAGE_SIZE = 40;
const SCAN_BUDGET = Number(process.env.STASHDB_FILTER_SCAN_BUDGET ?? 5);
/** Crawled lists are kept as long as StashDB answers are; Refresh starts over. */
const CURSOR_TTL_MS = STASHDB_CACHE_TTL_MS;
const CURSOR_MAX_ENTRIES = 200;

export type Orientation = "gay" | "lesbian" | "straight";

/** Crawl rounds allowed when the whole list is ordered at once, whatever `SCAN_BUDGET` says. */
const RANK_SCAN_BUDGET = 20;

interface Cursor {
  visible: Scene[];
  seen: Set<string>;
  rawPage: number;
  exhausted: boolean;
  at: number;
  /** The whole list in ranked order, once it has been ordered; pages are then served from it. */
  ranked?: Scene[];
}

/**
 * Order the whole list instead of serving it in StashDB's order: crawl up to `limit` scenes, then
 * `order` them once. `order` returns null when it can't rank yet (no model), so the next page tries again.
 */
export interface RankOption {
  limit: number;
  order: (scenes: Scene[]) => Promise<Scene[] | null>;
}
const cursors = new Map<string, Cursor>();

/** A page of a ranked list: the whole list is known, so the count is exact. */
function rankedPage(ranked: Scene[], skip: number, perPage: number): { count: number; scenes: Scene[]; approximateCount: boolean } {
  return { count: ranked.length, scenes: ranked.slice(skip, skip + perPage), approximateCount: false };
}

export function parseHide(v: unknown): Orientation[] {
  return typeof v === "string" ? (v.split(",").filter((o) => o === "gay" || o === "lesbian" || o === "straight") as Orientation[]) : [];
}

function orientationHidden(scene: Scene, hide: Orientation[]): boolean {
  if (hide.length === 0) return false;
  const genders = new Set(scene.performers.map((p) => p.performer.gender));
  const f = genders.has("FEMALE");
  const m = genders.has("MALE");
  let o: Orientation | null = null;
  if (m && f) o = "straight";
  else if (m) o = "gay";
  else if (f) o = "lesbian";
  return o !== null && hide.includes(o);
}

type FilterOpts = { requireUnadded?: boolean; maxDurationSeconds?: number; excludeIds?: Set<string>; hide?: Orientation[]; bypassCache?: boolean; rank?: RankOption };
type RawFetch = (rawPage: number, perPage: number) => Promise<{ scenes: Scene[]; approximateCount?: boolean }>;

function shown(scene: Scene, kind: string | undefined, opts: FilterOpts): boolean {
  if (kind && ALREADY_ADDED_KINDS.has(kind)) return false;
  if (opts.maxDurationSeconds && (!scene.duration || scene.duration > opts.maxDurationSeconds)) return false;
  return !orientationHidden(scene, opts.hide ?? []);
}

/** Reads one raw page into the cursor. Returns false when the source can't say whether more follow. */
async function crawlOnce(
  entry: Cursor,
  fetchRawPage: RawFetch,
  cfg: AppConfig,
  clients: { localStash: LocalStashClient; whisparr: WhisparrClient },
  opts: FilterOpts,
): Promise<boolean> {
  const raw = await fetchRawPage(entry.rawPage, RAW_PAGE_SIZE);
  const fresh = raw.scenes.filter((s) => !entry.seen.has(s.id));
  fresh.forEach((s) => entry.seen.add(s.id));
  const statuses = opts.requireUnadded ? await Promise.all(fresh.map((s) => getSceneStatus(cfg, s.id, clients))) : null;
  fresh.forEach((scene, i) => {
    if (shown(scene, statuses?.[i].kind, opts)) entry.visible.push(scene);
  });
  if (raw.scenes.length === RAW_PAGE_SIZE) entry.rawPage++;
  else if (raw.approximateCount) return false;
  else entry.exhausted = true;
  return true;
}

/**
 * Drops what is skipped or excluded now. A cursor outlives the statuses it was crawled with, so
 * scenes added since are dropped too, from the in-memory Whisparr list.
 */
async function hiddenNow(
  cfg: AppConfig,
  clients: { whisparr: WhisparrClient },
  opts: FilterOpts,
): Promise<(list: Scene[]) => Scene[]> {
  const added = opts.requireUnadded && isWhisparrConfigured(cfg) && clients.whisparr ? await clients.whisparr.sceneIndex().catch(() => null) : null;
  const excluded = opts.excludeIds;
  if (!excluded?.size && !added?.size) return (list) => list;
  return (list) => list.filter((s) => !excluded?.has(s.id) && !added?.has(s.id));
}

export async function fetchFilteredPage(
  cfg: AppConfig,
  clients: { localStash: LocalStashClient; whisparr: WhisparrClient },
  fetchRawPage: RawFetch,
  page: number,
  perPage: number,
  cacheKey: string,
  opts: FilterOpts = {},
): Promise<{ count: number; scenes: Scene[]; approximateCount: boolean }> {
  const skip = (page - 1) * perPage;
  const rank = opts.rank;
  if (opts.bypassCache) cursors.delete(cacheKey);
  let entry = cursors.get(cacheKey);
  if (!entry || Date.now() - entry.at > CURSOR_TTL_MS) {
    entry = { visible: [], seen: new Set(), rawPage: 1, exhausted: false, at: Date.now() };
    cursors.set(cacheKey, entry);
    capMap(cursors, CURSOR_MAX_ENTRIES);
  }
  const unexcluded = await hiddenNow(cfg, clients, opts);
  const visible = () => unexcluded(entry!.visible);

  if (entry.ranked && rank) return rankedPage(unexcluded(entry.ranked), skip, perPage);
  const wanted = rank ? rank.limit : skip + perPage;
  const budget = rank ? RANK_SCAN_BUDGET : SCAN_BUDGET;
  for (let round = 0; round < budget && !entry.exhausted && visible().length < wanted; round++) {
    if (!(await crawlOnce(entry, fetchRawPage, cfg, clients, opts))) break;
  }

  if (rank) {
    const ranked = await rank.order(visible().slice(0, rank.limit));
    if (ranked) {
      entry.ranked = ranked;
      return rankedPage(ranked, skip, perPage);
    }
  }

  const all = visible();
  return {
    count: entry.exhausted ? all.length : all.length + 1,
    scenes: all.slice(skip, skip + perPage),
    approximateCount: !entry.exhausted,
  };
}

async function demo(): Promise<void> {
  const cfg = {} as AppConfig;
  const clients = {} as { localStash: LocalStashClient; whisparr: WhisparrClient };
  const scene = (n: number): Scene => ({ id: `s${n}`, title: `${n}`, release_date: null, duration: null, studio: null, tags: [], images: [], performers: [] });
  // 100 scenes over three raw pages; the higher the number, the better the score.
  const all = Array.from({ length: 100 }, (_, i) => scene(i));
  let requests = 0;
  const fetchRaw = (rawPage: number, pp: number) => {
    requests++;
    return Promise.resolve({ scenes: all.slice((rawPage - 1) * pp, rawPage * pp) });
  };
  const order = (scenes: Scene[]) => Promise.resolve([...scenes].sort((a, b) => Number(b.title) - Number(a.title)));
  const rank: RankOption = { limit: 60, order };

  const p1 = await fetchFilteredPage(cfg, clients, fetchRaw, 1, 10, "t", { rank });
  assert.deepEqual(p1.scenes.map((s) => s.id).slice(0, 3), ["s59", "s58", "s57"], "the best of the first 60 come first, even from the second raw page");
  assert.equal(p1.count, 60, "capped at the limit");
  assert.equal(requests, 2, "crawls only as far as the limit");
  const p2 = await fetchFilteredPage(cfg, clients, fetchRaw, 2, 10, "t", { rank, excludeIds: new Set(["s59"]) });
  assert.equal(p2.scenes[0].id, "s48", "a skipped scene drops out without reordering the rest");
  assert.equal(requests, 2, "later pages come from the ranked list");

  let ready = false;
  const notYet: RankOption = { limit: 30, order: (scenes) => (ready ? order(scenes) : Promise.resolve(null)) };
  const u = await fetchFilteredPage(cfg, clients, fetchRaw, 1, 5, "u", { rank: notYet });
  assert.equal(u.scenes[0].id, "s0", "without a model the list keeps StashDB's order");
  ready = true;
  const v = await fetchFilteredPage(cfg, clients, fetchRaw, 1, 5, "u", { rank: notYet });
  assert.equal(v.scenes[0].id, "s29", "ranked once the model is ready");

  const plain = await fetchFilteredPage(cfg, clients, fetchRaw, 1, 10, "plain");
  assert.equal(plain.scenes[0].id, "s0", "without ranking nothing changes");
  console.log("statusFilter.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await demo();
}
