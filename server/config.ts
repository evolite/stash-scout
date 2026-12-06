import type { Theme } from "../shared/theme.js";

export interface AppConfig {
  port: number;
  stashdbUrl: string;
  stashdbApiKey?: string;
  localStashUrl?: string;
  localStashApiKey?: string;
  localStashRootUrl?: string;
  whisparrBaseUrl?: string;
  whisparrApiKey?: string;
  whisparrRootFolderPath?: string;
  whisparrQualityProfileId?: number;
  favoritesSubscribed?: boolean;
  favoritesAutoAdd?: boolean;
  preferenceScoring?: boolean;
  /** Auto-add only scenes scoring at least this (50-95); null/undefined = add every match. */
  autoAddMinScore?: number | null;
  extraHeaders?: string;
  authMode: "off" | "local" | "oidc";
  authUsername?: string;
  authPasswordHash?: string;
  oidcIssuer?: string;
  oidcClientId?: string;
  oidcClientSecret?: string;
  oidcAllowed?: string;
  /** Shown in the navbar, login page and browser tab; empty = "Stash Scout". */
  brandName?: string;
  /** Uploaded images as data: URLs (validated in branding.ts). */
  brandLogo?: string;
  brandFavicon?: string;
  /** Preset, accent and custom CSS, served as /theme.css (see shared/theme.ts). */
  theme?: Theme;
}

export function isStashDBConfigured(cfg: AppConfig): boolean {
  return !!cfg.stashdbApiKey;
}

export function isLocalStashConfigured(cfg: AppConfig): boolean {
  return !!(cfg.localStashUrl && cfg.localStashApiKey);
}

export function isWhisparrConfigured(cfg: AppConfig): boolean {
  return !!(cfg.whisparrBaseUrl && cfg.whisparrApiKey);
}

export const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function extraHeaders(cfg: AppConfig): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (cfg.extraHeaders ?? "").split("\n")) {
    const i = line.indexOf(":");
    const name = line.slice(0, i).trim();
    if (i < 0 || !HEADER_NAME.test(name)) continue;
    out[name] = line.slice(i + 1).trim();
  }
  return out;
}
