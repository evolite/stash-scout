import { db } from "./db.js";
import { isStashDBConfigured, type AppConfig } from "./config.js";
import type { StashDBClient } from "./stashdbClient.js";

const SETTINGS_KEY = "tag_categories";
const TTL_MS = 24 * 60 * 60_000;
const RETRY_MS = 10 * 60_000;

/**
 * StashDB's category for every tag (Acts, Clothing, Relations, ...), by lowercased name or alias.
 * Kept in the settings table so a restart doesn't refetch, and refreshed in the background once a day.
 */
export class TagCategories {
  private map: Map<string, string> | null = null;
  private fetchedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly cfg: AppConfig,
    private readonly stashdb: StashDBClient,
  ) {
    const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(SETTINGS_KEY) as { value: string } | undefined;
    if (row) {
      const saved = JSON.parse(row.value) as { fetchedAt: number; entries: [string, string][] };
      this.map = new Map(saved.entries);
      this.fetchedAt = saved.fetchedAt;
    }
  }

  /** Changes whenever the categories do, so the scorer knows to retrain. */
  get version(): string {
    return this.map ? `${this.fetchedAt}:${this.map.size}` : "none";
  }

  /** Served stale while a refresh runs; only the very first fetch is waited for. Empty when StashDB is unavailable. */
  async current(): Promise<ReadonlyMap<string, string>> {
    if (Date.now() - this.fetchedAt > TTL_MS && !this.loading && isStashDBConfigured(this.cfg)) {
      this.loading = this.fetch().finally(() => (this.loading = null));
    }
    if (!this.map && this.loading) await this.loading;
    return this.map ?? new Map();
  }

  private async fetch(): Promise<void> {
    try {
      const tags = await this.stashdb.getTagCategories();
      const map = new Map<string, string>();
      for (const t of tags) {
        if (!t.category) continue;
        for (const n of [t.name, ...t.aliases]) if (!map.has(n.toLowerCase())) map.set(n.toLowerCase(), t.category);
      }
      this.map = map;
      this.fetchedAt = Date.now();
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(
        SETTINGS_KEY,
        JSON.stringify({ fetchedAt: this.fetchedAt, entries: [...map] }),
      );
    } catch (err) {
      console.warn("tag categories: could not fetch from StashDB:", (err as Error).message);
      this.fetchedAt = Date.now() - TTL_MS + RETRY_MS;
    }
  }
}
