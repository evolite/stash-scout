import type { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import type { PerformerAttributes, Scene } from "../shared/types.js";

/**
 * What performers look like on StashDB, kept in the app's database so the Preference Scorer can learn
 * the user's "type" from past decisions (Whisparr only knows performer ids). Feed scenes bring their
 * performers' attributes along, so most of the cache fills for free; the rest is fetched a little at a
 * time so the shared StashDB rate limit stays free for browsing.
 */

const TTL_MS = 30 * 86_400_000;

type Fetch = (ids: string[]) => Promise<PerformerAttributes[]>;

/** Cached attributes by performer id; performers StashDB doesn't know are left out. */
export function cachedAttributes(db: DatabaseSync): Map<string, PerformerAttributes> {
  const rows = db.prepare("SELECT id, data FROM performer_attributes WHERE data IS NOT NULL").all() as { id: string; data: string }[];
  return new Map(rows.map((r) => [r.id, JSON.parse(r.data) as PerformerAttributes]));
}

/** Stores attributes; ids asked for but not returned are remembered as unknown until they go stale. */
export function storeAttributes(db: DatabaseSync, found: PerformerAttributes[], askedFor: string[] = [], now = new Date()): void {
  const at = now.toISOString();
  const upsert = db.prepare("INSERT INTO performer_attributes (id, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at");
  const seen = new Set<string>();
  db.exec("BEGIN");
  try {
    for (const a of found) {
      seen.add(a.id);
      upsert.run(a.id, JSON.stringify(pick(a)), at);
    }
    for (const id of askedFor) if (!seen.has(id)) upsert.run(id, null, at);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}

function pick(a: PerformerAttributes): PerformerAttributes {
  const { id, gender, birth_date, ethnicity, hair_color, eye_color, height, cup_size, breast_type, tattoos, piercings } = a;
  return { id, gender, birth_date, ethnicity, hair_color, eye_color, height, cup_size, breast_type, tattoos, piercings };
}

/** Of `ids`, the ones never fetched or fetched too long ago. */
export function staleIds(db: DatabaseSync, ids: Iterable<string>, now = Date.now()): string[] {
  const fresh = new Set(
    (db.prepare("SELECT id FROM performer_attributes WHERE fetched_at >= ?").all(new Date(now - TTL_MS).toISOString()) as { id: string }[]).map((r) => r.id),
  );
  return [...new Set(ids)].filter((id) => !fresh.has(id));
}

const PER_REQUEST = 100;

/** The cache as the Preference Scorer uses it. */
/** After a failed fetch, wait this long before asking StashDB again. */
const RETRY_MS = 10 * 60_000;

export class PerformerTypes {
  private running: Promise<void> | null = null;
  private failedAt = 0;
  private memo: { version: number; map: Map<string, PerformerAttributes> } | null = null;
  /** Bumped whenever the cache changes, so the scorer knows to retrain. */
  version = 0;

  constructor(
    private readonly db: DatabaseSync,
    private readonly fetch: Fetch,
  ) {}

  cached(): Map<string, PerformerAttributes> {
    if (this.memo?.version !== this.version) this.memo = { version: this.version, map: cachedAttributes(this.db) };
    return this.memo.map;
  }

  /** Fetches up to `maxRequests` batches of stale performers; one fill at a time. */
  fill(ids: Iterable<string>, maxRequests: number): Promise<void> {
    if (this.running) return this.running;
    if (Date.now() - this.failedAt < RETRY_MS) return Promise.resolve();
    const todo = staleIds(this.db, ids).slice(0, maxRequests * PER_REQUEST);
    if (todo.length === 0) return Promise.resolve();
    this.running = this.fetch(todo)
      .then((found) => {
        storeAttributes(this.db, found, todo);
        this.version++;
      })
      .catch((err: Error) => {
        this.failedAt = Date.now();
        console.warn("preference scorer: could not fetch performer attributes:", err.message);
      })
      .finally(() => (this.running = null));
    return this.running;
  }

  /** Keeps the attributes feed scenes came with, so decisions made on them can be learned from. */
  remember(scenes: Pick<Scene, "performers">[]): void {
    const seen = new Map<string, PerformerAttributes>();
    for (const { performer: p } of scenes.flatMap((s) => s.performers)) {
      if (p.birth_date === undefined) continue; // not fetched with attributes
      seen.set(p.id, { id: p.id, gender: p.gender, birth_date: p.birth_date ?? null, ethnicity: p.ethnicity ?? null, hair_color: p.hair_color ?? null, eye_color: p.eye_color ?? null, height: p.height ?? null, cup_size: p.cup_size ?? null, breast_type: p.breast_type ?? null, tattoos: p.tattoos ?? null, piercings: p.piercings ?? null });
    }
    const stale = staleIds(this.db, seen.keys());
    if (stale.length === 0) return;
    storeAttributes(this.db, stale.map((id) => seen.get(id)!));
    this.version++;
  }
}

function bucket(v: number, edges: number[], labels: string[]): string {
  const i = edges.findIndex((e) => v < e);
  return labels[i === -1 ? labels.length - 1 : i];
}

function cupGroup(cup: string): string | null {
  const letters = cup.toUpperCase().replaceAll(/[^A-Z]/g, "");
  if (!letters) return null;
  if (letters === "A" || letters === "AA" || letters === "B") return "A-B";
  if (letters === "C" || letters === "D") return "C-D";
  return "DD+";
}

function ageAt(birth: string, date: string): number | null {
  const b = Date.parse(birth);
  const d = Date.parse(date);
  if (Number.isNaN(b) || Number.isNaN(d)) return null;
  return (d - b) / (365.25 * 86_400_000);
}

/**
 * A performer's looks as feature keys, e.g. `a:FEMALE:hair=BLONDE`. The gender is part of every key,
 * so each gender's attributes are learned on their own. `sceneDate` gives their age in the scene.
 */
export function typeKeys(a: Partial<PerformerAttributes>, sceneDate?: string | null): string[] {
  const g = `a:${a.gender ?? "UNKNOWN"}:`;
  const out: string[] = [];
  const add = (field: string, v: string | null | undefined) => {
    if (v) out.push(`${g}${field}=${v.toUpperCase()}`);
  };
  add("ethnicity", a.ethnicity);
  add("hair", a.hair_color);
  add("eyes", a.eye_color);
  if (a.height) add("height", bucket(a.height, [155, 165, 175], ["<155", "155-164", "165-174", "175+"]));
  if (a.cup_size) add("cup", cupGroup(a.cup_size));
  if (a.breast_type && a.breast_type !== "NA") add("breasts", a.breast_type);
  if (a.tattoos) add("tattoos", a.tattoos.length > 0 ? "yes" : "no");
  if (a.piercings) add("piercings", a.piercings.length > 0 ? "yes" : "no");
  const age = a.birth_date && sceneDate ? ageAt(a.birth_date, sceneDate) : null;
  if (age !== null && age >= 16 && age < 80) add("age", bucket(age, [22, 26, 31, 36, 41], ["18-21", "22-25", "26-30", "31-35", "36-40", "41+"]));
  return out;
}

async function demo(): Promise<void> {
  const { openDb } = await import("./db.js");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const tmp = mkdtempSync(path.join(tmpdir(), "stash-scout-attrs-"));
  const db = openDb(tmp);

  const amy: PerformerAttributes = { id: "amy", gender: "FEMALE", birth_date: "2000-06-01", ethnicity: "Caucasian", hair_color: "BLONDE", eye_color: null, height: 168, cup_size: "34DD", breast_type: "NATURAL", tattoos: [], piercings: [{ location: "navel" }] };
  assert.deepEqual(typeKeys(amy, "2024-01-01"), [
    "a:FEMALE:ethnicity=CAUCASIAN",
    "a:FEMALE:hair=BLONDE",
    "a:FEMALE:height=165-174",
    "a:FEMALE:cup=DD+",
    "a:FEMALE:breasts=NATURAL",
    "a:FEMALE:tattoos=NO",
    "a:FEMALE:piercings=YES",
    "a:FEMALE:age=22-25",
  ]);
  assert.deepEqual(typeKeys({ gender: "MALE", hair_color: "Black", breast_type: "NA", tattoos: null }), ["a:MALE:hair=BLACK"], "unknowns are left out; gender keeps keys apart");
  assert.deepEqual(typeKeys({ birth_date: "1990-01-01" }), [], "no scene date, no age");

  let calls = 0;
  const filler = new PerformerTypes(db, (ids) => {
    calls++;
    return Promise.resolve(ids.includes("amy") ? [amy] : []);
  });
  await filler.fill(["amy", "gone", "amy"], 1);
  assert.equal(calls, 1);
  assert.deepEqual([...cachedAttributes(db).keys()], ["amy"], "unknown performers aren't returned");
  assert.deepEqual(staleIds(db, ["amy", "gone", "new"]), ["new"], "unknown performers aren't asked about again until stale");
  assert.deepEqual(staleIds(db, ["amy"], Date.now() + TTL_MS + 1000), ["amy"], "old entries go stale");
  await filler.fill(["amy", "gone"], 1);
  assert.equal(calls, 1, "nothing stale, nothing fetched");
  const failing = new PerformerTypes(db, () => {
    calls++;
    return Promise.reject(new Error("down"));
  });
  const warn = console.warn;
  console.warn = () => {};
  await failing.fill(["x"], 1);
  await failing.fill(["x"], 1);
  console.warn = warn;
  assert.equal(calls, 2, "a failed fetch isn't retried straight away");
  const v = filler.version;
  filler.remember([{ performers: [{ performer: { ...amy, id: "bea", name: "Bea", hair_color: "RED" }, as: null }, { performer: { id: "cat", name: "Cat", gender: null }, as: null }] }]);
  assert.equal(filler.cached().get("bea")?.hair_color, "RED", "feed scenes fill the cache");
  assert.ok(!filler.cached().has("cat"), "a performer without attributes isn't stored");
  assert.ok(filler.version > v);

  db.close();
  rmSync(tmp, { recursive: true, force: true });
  console.log("performerAttributes.ts self-check passed");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await demo();
}
