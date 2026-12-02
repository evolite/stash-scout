import { extraHeaders, isWhisparrConfigured, type AppConfig } from "./config.js";

export interface WhisparrScene {
  id: number;
  stashId?: string;
  foreignId?: string;
  monitored: boolean;
  hasFile: boolean;
  title?: string;
  added?: string;
  /** When the scene was released (ISO date). */
  releaseDate?: string;
  tags?: number[];
  studioForeignId?: string;
  studioTitle?: string;
  performerForeignIds?: string[];
  performerNames?: string[];
  genres?: string[];
}

/** What a skip changed in Whisparr. */
export interface SkipUndo {
  /** The skip created the entry, so undo deletes it. */
  created: boolean;
  /** The entry was monitored before the skip unmonitored it. */
  wasMonitored: boolean;
}

export class WhisparrError extends Error {
  constructor(message: string, readonly status: number, readonly body: string) {
    super(message);
  }
}

export const SKIP_TAG_LABEL = "scout-skip";
/** Marks entries added by auto-add, so they aren't counted as the user's own adds. */
export const AUTO_TAG_LABEL = "scout-auto";
const TAG_CACHE_TTL_MS = 60_000;

export interface WhisparrQueueItem {
  id: number;
  movieId: number;
  size?: number;
  sizeleft?: number;
  status?: string;
  trackedDownloadState?: string;
}

/**
 * The scene list only changes through stash-scout's own writes, which patch it in place, so it is
 * refetched once a day (or on Refresh). An expired list keeps serving while the new one loads.
 */
const MOVIE_CACHE_TTL_MS = 24 * 3_600_000;
const MOVIE_RETRY_MS = 60_000;
const QUEUE_CACHE_TTL_MS = 5_000;

const FETCH_TIMEOUT_MS = 15_000;

export class WhisparrClient {
  private movieListCache?: { fetchedAt: number; promise: Promise<WhisparrScene[]> };
  private movieRefetch?: Promise<void>;
  /** Bumped by every in-place patch, so a refetch that raced a write doesn't drop it. */
  private movieWrites = 0;
  private queueCache?: { fetchedAt: number; promise: Promise<WhisparrQueueItem[]> };
  private movieIndex?: { list: WhisparrScene[]; byKey: Map<string, WhisparrScene>; byId: Map<number, WhisparrScene> };
  private queueIndex?: { list: WhisparrQueueItem[]; byMovieId: Map<number, WhisparrQueueItem> };
  private readonly tagCache = new Map<string, { at: number; promise: Promise<number | null> }>();

  constructor(private readonly cfg: AppConfig) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let base = this.cfg.whisparrBaseUrl!;
    while (base.endsWith("/")) base = base.slice(0, -1);
    const url = `${base}/api/v3${path}`;
    const headers = new Headers({ ...extraHeaders(this.cfg), ...Object.fromEntries(new Headers(init.headers)) });
    headers.set("X-Api-Key", this.cfg.whisparrApiKey!);
    if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
    const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const text = await res.text();
    if (!res.ok) throw new WhisparrError(`Whisparr ${init.method ?? "GET"} ${path} failed: HTTP ${res.status}`, res.status, text);
    // DELETE answers 200 with an empty body.
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async getRootFolders() {
    return this.request<{ id: number; path: string }[]>("/rootfolder");
  }

  async getQualityProfiles() {
    return this.request<{ id: number; name: string }[]>("/qualityprofile");
  }

  private getMovieList(): Promise<WhisparrScene[]> {
    const cache = this.movieListCache;
    if (!cache) return this.fetchMovieList();
    if (Date.now() - cache.fetchedAt >= MOVIE_CACHE_TTL_MS) this.refetchMovieList();
    return cache.promise;
  }

  private fetchMovieList(): Promise<WhisparrScene[]> {
    const promise = this.request<WhisparrScene[]>("/movie").catch((err) => {
      if (this.movieListCache?.promise === promise) this.movieListCache = undefined;
      throw err;
    });
    this.movieListCache = { fetchedAt: Date.now(), promise };
    return promise;
  }

  /** Loads a fresh list in the background and swaps it in; the current one keeps serving meanwhile. */
  private refetchMovieList(): void {
    if (this.movieRefetch) return;
    const writes = this.movieWrites;
    this.movieRefetch = this.request<WhisparrScene[]>("/movie")
      .then((list) => {
        // A write landed while this was loading and may be missing from it: keep the patched list, retry soon.
        if (this.movieWrites !== writes) return this.retryMoviesSoon();
        this.movieListCache = { fetchedAt: Date.now(), promise: Promise.resolve(list) };
      })
      .catch((err: Error) => {
        console.warn("whisparr: could not refresh the scene list:", err.message);
        this.retryMoviesSoon();
      })
      .finally(() => (this.movieRefetch = undefined));
  }

  private retryMoviesSoon(): void {
    if (this.movieListCache) this.movieListCache.fetchedAt = Date.now() - MOVIE_CACHE_TTL_MS + MOVIE_RETRY_MS;
  }

  /** Rereads the scene list now (the Refresh buttons), to pick up changes made outside stash-scout. */
  async refreshMovies(): Promise<void> {
    if (!isWhisparrConfigured(this.cfg)) return;
    if (!this.movieListCache) {
      await this.fetchMovieList().catch(() => undefined);
      return;
    }
    this.refetchMovieList();
    await this.movieRefetch;
  }

  /** Every scene Whisparr has, by StashDB id: all of them count as already added. */
  async sceneIndex(): Promise<ReadonlyMap<string, WhisparrScene>> {
    return (await this.getMovieIndex()).byKey;
  }

  async getSceneByStashId(stashId: string): Promise<WhisparrScene | null> {
    return (await this.getMovieIndex()).byKey.get(stashId) ?? null;
  }

  private async getMovieIndex() {
    const list = await this.getMovieList();
    if (this.movieIndex?.list !== list) {
      const byKey = new Map<string, WhisparrScene>();
      const byId = new Map<number, WhisparrScene>();
      for (const m of list) {
        if (m.stashId && !byKey.has(m.stashId)) byKey.set(m.stashId, m);
        if (m.foreignId && !byKey.has(m.foreignId)) byKey.set(m.foreignId, m);
        byId.set(m.id, m);
      }
      this.movieIndex = { list, byKey, byId };
    }
    return this.movieIndex;
  }

  private async patchMovie(movie: WhisparrScene) {
    this.movieWrites++;
    const cache = this.movieListCache;
    if (!cache) return;
    const list = await cache.promise.catch(() => undefined);
    if (!list || this.movieListCache !== cache) return;
    const i = list.findIndex((m) => m.id === movie.id);
    if (i >= 0) list[i] = movie;
    else list.push(movie);
    this.movieIndex = undefined;
  }

  private getQueue(): Promise<WhisparrQueueItem[]> {
    const now = Date.now();
    if (this.queueCache && now - this.queueCache.fetchedAt < QUEUE_CACHE_TTL_MS) {
      return this.queueCache.promise;
    }
    const promise = this.request<{ records?: WhisparrQueueItem[] } | WhisparrQueueItem[]>("/queue/details?includeMovie=false")
      .then((data) => (Array.isArray(data) ? data : data.records ?? []))
      .catch((err) => {
        this.queueCache = undefined;
        throw err;
      });
    this.queueCache = { fetchedAt: now, promise };
    return promise;
  }

  async getQueueForMovie(movieId: number): Promise<WhisparrQueueItem | null> {
    const queue = await this.getQueue();
    if (this.queueIndex?.list !== queue) {
      const byMovieId = new Map<number, WhisparrQueueItem>();
      for (const q of queue) if (!byMovieId.has(q.movieId)) byMovieId.set(q.movieId, q);
      this.queueIndex = { list: queue, byMovieId };
    }
    return this.queueIndex.byMovieId.get(movieId) ?? null;
  }

  async getBulkStatusSource(): Promise<{ movies: WhisparrScene[]; queue: WhisparrQueueItem[] }> {
    const [movies, queue] = await Promise.all([this.getMovieList(), this.getQueue()]);
    return { movies, queue };
  }

  async setMonitored(movieId: number, monitored: boolean): Promise<WhisparrScene> {
    const movie = (await this.getMovieIndex()).byId.get(movieId);
    if (!movie) throw new Error(`Whisparr movie ${movieId} not found`);
    // Re-monitoring by hand makes it the user's own add, even if auto-add created it.
    const autoTag = monitored ? await this.findTagId(AUTO_TAG_LABEL) : null;
    const tags = autoTag === null ? movie.tags : (movie.tags ?? []).filter((t) => t !== autoTag);
    return this.updateMovie({ ...movie, monitored, tags });
  }

  private requireFullConfig(): { qualityProfileId: number; rootFolderPath: string } {
    if (!this.cfg.whisparrRootFolderPath || typeof this.cfg.whisparrQualityProfileId !== "number") {
      throw new Error("Whisparr is not fully configured (missing root folder or quality profile).");
    }
    return { qualityProfileId: this.cfg.whisparrQualityProfileId, rootFolderPath: this.cfg.whisparrRootFolderPath };
  }

  private async createMovie(stashId: string, opts: { monitored: boolean; search: boolean; tags: number[] }): Promise<WhisparrScene> {
    const body = {
      foreignId: stashId,
      stashId,
      monitored: opts.monitored,
      ...this.requireFullConfig(),
      tags: opts.tags,
      title: "added via Stash Scout",
      addOptions: { monitor: "none", searchForMovie: opts.search },
    };
    const result = await this.request<WhisparrScene>("/movie", { method: "POST", body: JSON.stringify(body) });
    await this.patchMovie(result);
    return result;
  }

  private async updateMovie(movie: WhisparrScene): Promise<WhisparrScene> {
    const updated = await this.request<WhisparrScene>(`/movie/${movie.id}`, { method: "PUT", body: JSON.stringify(movie) });
    await this.patchMovie(updated);
    return updated;
  }

  /**
   * Adds and monitors a scene. A skipped scene already in Whisparr is un-skipped and searched instead.
   * `auto` marks it as added by auto-add rather than by the user.
   */
  async addScene(stashId: string, opts: { auto?: boolean } = {}): Promise<WhisparrScene> {
    const existing = await this.getSceneByStashId(stashId);
    const skipTag = await this.findSkipTagId();
    if (existing && skipTag !== null && existing.tags?.includes(skipTag)) {
      const updated = await this.updateMovie({ ...existing, monitored: true, tags: existing.tags.filter((t) => t !== skipTag) });
      await this.request("/command", { method: "POST", body: JSON.stringify({ name: "MoviesSearch", movieIds: [updated.id] }) });
      return updated;
    }
    const tags = opts.auto ? [await this.ensureTagId(AUTO_TAG_LABEL)] : [];
    return this.createMovie(stashId, { monitored: true, search: true, tags });
  }

  getMovies(): Promise<WhisparrScene[]> {
    return this.getMovieList();
  }

  /** The id of a tag by label, or null if it doesn't exist yet. Never creates it. */
  findTagId(label: string): Promise<number | null> {
    const now = Date.now();
    const cached = this.tagCache.get(label);
    if (cached && now - cached.at < TAG_CACHE_TTL_MS) return cached.promise;
    const promise = this.request<{ id: number; label: string }[]>("/tag")
      .then((tags) => tags.find((t) => t.label === label)?.id ?? null)
      .catch((err) => {
        this.tagCache.delete(label);
        throw err;
      });
    this.tagCache.set(label, { at: now, promise });
    return promise;
  }

  findSkipTagId(): Promise<number | null> {
    return this.findTagId(SKIP_TAG_LABEL);
  }

  private async ensureTagId(label: string): Promise<number> {
    const existing = await this.findTagId(label);
    if (existing !== null) return existing;
    const created = await this.request<{ id: number }>("/tag", { method: "POST", body: JSON.stringify({ label }) });
    this.tagCache.set(label, { at: Date.now(), promise: Promise.resolve(created.id) });
    return created.id;
  }

  async isSkipped(movie: WhisparrScene): Promise<boolean> {
    if (!movie.tags?.length) return false;
    const tag = await this.findSkipTagId();
    return tag !== null && movie.tags.includes(tag);
  }

  /**
   * Records a skip in Whisparr: a new unmonitored, never-searched entry with the skip tag,
   * or the tag added to an entry that already exists. `created` tells undo which one to reverse.
   */
  /** Skips a scene and says what it changed, which is all undo needs to put it back. */
  async skipScene(stashId: string): Promise<SkipUndo> {
    const tag = await this.ensureTagId(SKIP_TAG_LABEL);
    const existing = await this.getSceneByStashId(stashId);
    if (existing) {
      const tags = existing.tags ?? [];
      if (!tags.includes(tag) || existing.monitored) await this.updateMovie({ ...existing, monitored: false, tags: [...new Set([...tags, tag])] });
      return { created: false, wasMonitored: existing.monitored };
    }
    await this.createMovie(stashId, { monitored: false, search: false, tags: [tag] });
    return { created: true, wasMonitored: false };
  }

  /**
   * Undoes a skip: deletes the entry the skip created, or takes the tag off an entry that already
   * existed and puts its monitoring back. What isn't known (skips from before this was recorded) is
   * left alone, so an entry is never deleted on a guess. False if the scene isn't skipped any more.
   */
  async unskipScene(stashId: string, undo: Partial<SkipUndo>): Promise<boolean> {
    const movie = await this.getSceneByStashId(stashId);
    if (!movie || !(await this.isSkipped(movie))) return false;
    if (undo.created === true && !movie.hasFile) {
      await this.request(`/movie/${movie.id}?deleteFiles=false&addImportExclusion=false`, { method: "DELETE" });
      await this.dropMovie(movie.id);
    } else {
      const tag = await this.findSkipTagId();
      await this.updateMovie({ ...movie, monitored: undo.wasMonitored ?? movie.monitored, tags: (movie.tags ?? []).filter((t) => t !== tag) });
    }
    return true;
  }

  async listSkippedStashIds(): Promise<Set<string>> {
    const tag = await this.findSkipTagId();
    if (tag === null) return new Set();
    const ids = new Set<string>();
    for (const m of await this.getMovieList()) {
      const id = m.stashId ?? m.foreignId;
      if (id && m.tags?.includes(tag)) ids.add(id);
    }
    return ids;
  }

  private async dropMovie(movieId: number) {
    this.movieWrites++;
    const cache = this.movieListCache;
    if (!cache) return;
    const list = await cache.promise.catch(() => undefined);
    if (!list || this.movieListCache !== cache) return;
    const i = list.findIndex((m) => m.id === movieId);
    if (i >= 0) list.splice(i, 1);
    this.movieIndex = undefined;
  }

  async testConnection(): Promise<boolean> {
    try {
      await this.request("/system/status");
      return true;
    } catch {
      return false;
    }
  }
}
