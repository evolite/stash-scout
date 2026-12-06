import type { Scene, SceneStatus, GlobalExcludeTag, StatsSummary, PerformerDetails, PerformerResult, StudioDetails, SavedFilter as BaseSavedFilter, SavedPerformerSearch } from "../../shared/types.js";
import type { Theme } from "../../shared/theme.js";
import { hideParam } from "./genderPrefs.js";
export interface PreferenceStatus {
  enabled: boolean;
  state: "off" | "training" | "ready" | "not-enough-data" | "unavailable";
  adds: number;
  skips: number;
  removed: number;
  rated: number;
  opinions: { performers: number; studios: number };
  auc?: number;
  ratingCorrelation?: number;
  recentAuc?: number;
  recentInApp?: boolean;
  inApp: number;
  liveAuc?: number;
  liveDecisions: number;
  thresholds?: { t: number; precision: number; recall: number }[];
  /** How much each input counts in the model, by input name. */
  weights?: Record<string, number>;
  /** Held-out scores of adds and skips in ten bands (0-9 ... 90-100). */
  histogram?: { adds: number[]; skips: number[] };
  /** Performers in your decisions whose looks are known. */
  looks: number;
  autoAddMinScore: number | null;
  error?: string;
}

export interface ExcludeSuggestion {
  name: string;
  adds: number;
  skips: number;
}

/** Same bar as the server's GATE_MIN_AUC: below it the auto-add gate is ignored. */
export const GATE_MIN_AUC = 0.75;

export interface AutoAddPreview {
  gate: "active" | "inactive";
  reason?: string;
  minScore?: number;
  wouldAdd: { id: string; title: string | null; score: number | null }[];
  held: { id: string; title: string | null; score: number | null }[];
}

export type { Scene, SceneStatus, GlobalExcludeTag, StatsSummary, PerformerDetails, PerformerResult, StudioDetails, SavedPerformerSearch };

export interface Branding {
  name: string;
  customName: boolean;
  logoUrl: string | null;
  faviconUrl: string | null;
}

export interface VersionInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  url: string;
  checkEnabled: boolean;
  checkedAt: number | null;
  error?: string;
}

export type PerformerSearchSummary = Omit<SavedPerformerSearch, "results"> & { resultCount: number };
export type PerformerQueryResult = { count: number; performers: PerformerResult[]; approximateCount?: boolean };

type NumMod = "GREATER_THAN" | "LESS_THAN" | "EQUALS";

export interface PerformerFilter {
  name?: string;
  gender?: string;
  ethnicity?: string;
  country?: string;
  birth_year?: number;
  birth_year_modifier?: "GREATER_THAN" | "LESS_THAN";
  is_favorite?: "1";
  eye_color?: string;
  hair_color?: string;
  height?: number;
  height_modifier?: NumMod;
  cup_size?: string;
  cup_size_modifier?: NumMod;
  tattoos?: "yes" | "no";
  piercings?: "yes" | "no";
  sort?: string;
  direction?: "ASC" | "DESC";
  page?: number;
  per_page?: number;
}

export interface SceneFilter {
  text?: string;
  tags?: string;
  tags_modifier?: "INCLUDES" | "INCLUDES_ALL" | "EXCLUDES";
  exclude_tags?: string;
  performers?: string;
  studios?: string;
  date?: string;
  date_modifier?: "EQUALS" | "GREATER_THAN" | "LESS_THAN";
  favorites?: "PERFORMER" | "STUDIO" | "ALL";
  unadded?: "1";
  max_duration?: number;
  sort?: string;
  direction?: "ASC" | "DESC";
  page?: number;
  per_page?: number;
  /** A list with a known end, e.g. the top 100 of a chart; the server can then order it by score as a whole. */
  limit?: number;
  /** With `limit`: order the whole list by preference score (Best first). */
  rank?: "1";
}

export type SavedFilter = BaseSavedFilter<SceneFilter>;

let sessionActive = false;
export function setSessionActive(on: boolean): void {
  sessionActive = on;
}

const getCache = new Map<string, { at: number; promise: Promise<unknown> }>();
function cachedGet<T>(path: string, ttlMs = 30_000): Promise<T> {
  let hit = getCache.get(path);
  if (!hit || Date.now() - hit.at > ttlMs) {
    const promise = req<T>(path).catch((err) => {
      getCache.delete(path);
      throw err;
    });
    hit = { at: Date.now(), promise };
    getCache.set(path, hit);
  }
  return hit.promise.then((v) => structuredClone(v) as T);
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (init.method && init.method !== "GET") getCache.clear();
  const res = await fetch(path, init);
  if (res.status === 401 && sessionActive && !path.startsWith("/api/auth/")) location.reload();
  if (!res.ok) {
    const detail = (await res.json().catch(() => null))?.error;
    throw new Error(detail ?? `${path} failed: HTTP ${res.status}`);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function qsValue(v: unknown): string {
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

function qs(filter: object): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(filter)) {
    if (v === undefined || v === null || v === "") continue;
    params.set(k, qsValue(v));
  }
  return params.toString();
}

async function downloadBackup(): Promise<void> {
  const res = await fetch("/api/settings/backup");
  if (res.status === 401 && sessionActive) location.reload();
  if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? `Backup failed: HTTP ${res.status}`);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(await res.blob());
  a.download = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? "stash-scout-backup.db";
  a.click();
  URL.revokeObjectURL(a.href);
}

export const api = {
  downloadBackup,
  queryScenes: (filter: SceneFilter, refresh = false) =>
    req<{ count: number; scenes: Scene[]; approximateCount?: boolean }>(`/api/scenes?${qs(filter)}${hideParam()}${refresh ? "&refresh=1" : ""}`),
  randomScenes: (filter: SceneFilter, refresh = false) =>
    req<{ count: number; scenes: Scene[]; approximateCount?: boolean }>(`/api/scenes/random?${qs(filter)}${hideParam()}${refresh ? "&refresh=1" : ""}`),
  subscribedFeed: (page: number, perPage: number, window: "week" | "month" | "year", source?: string, showInLibrary = false, refresh = false, rank = false) => {
    const sourceParam = source ? `&source=${encodeURIComponent(source)}` : "";
    return req<{ count: number; scenes: Scene[]; approximateCount?: boolean }>(
      `/api/subscribed-feed?page=${page}&per_page=${perPage}&window=${window}${sourceParam}${showInLibrary ? "&unadded=0" : ""}${hideParam()}${refresh ? "&refresh=1" : ""}${rank ? "&rank=1" : ""}`,
    );
  },
  queryPerformers: (filter: PerformerFilter, refresh = false) =>
    req<PerformerQueryResult>(`/api/performers?${qs(filter)}${refresh ? "&refresh=1" : ""}`),
  listPerformerSearches: () => req<PerformerSearchSummary[]>(`/api/performer-searches`),
  getPerformerSearch: (id: string) => req<SavedPerformerSearch>(`/api/performer-searches/${id}`),
  savePerformerSearch: (name: string, filter: PerformerFilter, results: unknown) =>
    req<SavedPerformerSearch>(`/api/performer-searches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, filter, results }),
    }),
  updatePerformerSearch: (id: string, patch: { name?: string; filter?: PerformerFilter; results?: unknown }) =>
    req<SavedPerformerSearch>(`/api/performer-searches/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  deletePerformerSearch: (id: string) => req(`/api/performer-searches/${id}`, { method: "DELETE" }),
  searchTags: (term: string) => req<{ id: string; name: string }[]>(`/api/tags/search?term=${encodeURIComponent(term)}`),
  tagsByIds: (ids: string[]) => (ids.length ? req<{ id: string; name: string }[]>(`/api/tags/byIds?ids=${ids.join(",")}`) : Promise.resolve([])),
  searchPerformers: (term: string) => req<{ id: string; name: string }[]>(`/api/performers/search?term=${encodeURIComponent(term)}`),
  performersByIds: (ids: string[]) =>
    ids.length ? req<{ id: string; name: string }[]>(`/api/performers/byIds?ids=${ids.join(",")}`) : Promise.resolve([]),
  performerDetails: (id: string) => req<PerformerDetails>(`/api/performers/${encodeURIComponent(id)}/details`),
  studioDetails: (id: string) => req<StudioDetails>(`/api/studios/${encodeURIComponent(id)}/details`),
  searchStudios: (term: string) => req<{ id: string; name: string }[]>(`/api/studios/search?term=${encodeURIComponent(term)}`),
  studiosByIds: (ids: string[]) =>
    ids.length ? req<{ id: string; name: string }[]>(`/api/studios/byIds?ids=${ids.join(",")}`) : Promise.resolve([]),
  sceneStatuses: (ids: string[]) =>
    req<Record<string, SceneStatus>>(`/api/scenes/status?ids=${ids.join(",")}`),
  /** `score` is the preference score the card showed, kept with the decision to measure the scorer. */
  addToWhisparr: (stashId: string, score?: number) =>
    req(`/api/whisparr/scenes/${stashId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ score }),
    }),
  setMonitored: (movieId: number, monitored: boolean, score?: number) =>
    req(`/api/whisparr/scenes/${movieId}/monitor`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ monitored, score }),
    }),
  listFilters: () => cachedGet<SavedFilter[]>(`/api/filters`),
  reorderFilters: (ids: string[]) =>
    req(`/api/filters/order`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
  saveFilter: (name: string, filter: SceneFilter) =>
    req<SavedFilter>(`/api/filters`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, filter }),
    }),
  deleteFilter: (id: string) => req(`/api/filters/${id}`, { method: "DELETE" }),
  setFilterSubscribed: (id: string, subscribed: boolean) =>
    req<SavedFilter>(`/api/filters/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ subscribed }),
    }),
  setFilterAutoAdd: (id: string, autoAdd: boolean) =>
    req<SavedFilter>(`/api/filters/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ autoAdd }),
    }),
  setFavoritesSubscribed: (enabled: boolean) =>
    req(`/api/settings/favorites-subscribed`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }),
  preferenceScoring: () => req<PreferenceStatus>(`/api/settings/preference-scoring`),
  setPreferenceScoring: (enabled: boolean) =>
    req<PreferenceStatus>(`/api/settings/preference-scoring`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }),
  setAutoAddThreshold: (minScore: number | null) =>
    req<PreferenceStatus>(`/api/settings/auto-add-threshold`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minScore }),
    }),
  autoAddPreview: () => req<AutoAddPreview>(`/api/auto-add/preview`),
  setFavoritesAutoAdd: (enabled: boolean) =>
    req(`/api/settings/favorites-auto-add`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    }),
  renameFilter: (id: string, name: string) =>
    req<SavedFilter>(`/api/filters/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  overwriteFilter: (id: string, filter: SceneFilter) =>
    req<SavedFilter>(`/api/filters/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filter }),
    }),
  ignoreScene: (id: string, score?: number) =>
    req(`/api/ignored-scenes`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, score }),
    }),
  undoLastSkip: () => req<{ id: string | null }>(`/api/ignored-scenes/latest`, { method: "DELETE" }),
  authStatus: () => req<{ mode: "off" | "local" | "oidc"; loggedIn: boolean }>(`/api/auth/status`),
  login: (username: string, password: string) =>
    req(`/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    }),
  logout: () => req(`/api/auth/logout`, { method: "POST" }),
  settings: () =>
    cachedGet<{ stashdbConfigured: boolean; localStashConfigured: boolean; whisparrConfigured: boolean; whisparrFullyConfigured: boolean }>(
      `/api/settings`,
    ),
  testSettings: () => req<{ stashdb: boolean; localStash: boolean; whisparr: boolean }>(`/api/settings/test`),
  getConfig: () =>
    cachedGet<{
      stashdbUrl: string;
      stashdbApiKeySet: boolean;
      localStashUrl: string;
      localStashApiKeySet: boolean;
      localStashRootUrl: string;
      whisparrBaseUrl: string;
      whisparrApiKeySet: boolean;
      whisparrRootFolderPath: string;
      whisparrQualityProfileId: number | null;
      favoritesSubscribed: boolean;
      favoritesAutoAdd: boolean;
      extraHeaderNames: string[];
      authMode: "off" | "local" | "oidc";
      authUsername: string;
      authPasswordSet: boolean;
      oidcIssuer: string;
      oidcClientId: string;
      oidcClientSecretSet: boolean;
      oidcAllowed: string;
    }>(`/api/settings/config`),
  updateConfig: (patch: Record<string, unknown>) =>
    req(`/api/settings/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
  whisparrOptions: () =>
    req<{ rootFolders: { id: number; path: string }[]; qualityProfiles: { id: number; name: string }[] }>(`/api/whisparr/options`),
  stats: () => cachedGet<StatsSummary>(`/api/stats`, 5_000),
  branding: () => req<Branding>(`/api/branding`),
  theme: () => req<Theme>(`/api/settings/theme`),
  /** Leave a field out to keep it; accent null goes back to the preset's. */
  updateTheme: (patch: Partial<Theme>) =>
    req<Theme>(`/api/settings/theme`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }),
  /** Leave a field out to keep it; null resets it to the default. */
  updateBranding: (patch: { name?: string | null; logo?: string | null; favicon?: string | null }) =>
    req<Branding>(`/api/settings/branding`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) }),
  version: (refresh = false) => req<VersionInfo>(`/api/version${refresh ? "?refresh=1" : ""}`),
  changelog: () => req<{ markdown: string }>(`/api/changelog`),
  listGlobalExcludeTags: () => cachedGet<GlobalExcludeTag[]>(`/api/global-exclude-tags`),
  addGlobalExcludeTag: (id: string, name: string) =>
    req<GlobalExcludeTag[]>(`/api/global-exclude-tags`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, name }),
    }),
  removeGlobalExcludeTag: (id: string) => req(`/api/global-exclude-tags/${id}`, { method: "DELETE" }),
  excludeSuggestions: () => req<ExcludeSuggestion[]>(`/api/global-exclude-tags/suggestions`),
  acceptExcludeSuggestion: (name: string) =>
    req<GlobalExcludeTag[]>(`/api/global-exclude-tags/suggestions/accept`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
  dismissExcludeSuggestion: (name: string) =>
    req(`/api/global-exclude-tags/suggestions/dismiss`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    }),
};
