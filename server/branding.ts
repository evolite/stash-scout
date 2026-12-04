import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Router, type Response } from "express";
import rateLimit from "express-rate-limit";
import type { AppConfig } from "./config.js";
import { updateConfig } from "./settingsStore.js";

export const DEFAULT_NAME = "Stash Scout";
const MAX_NAME = 40;
const MAX_IMAGE_BYTES = 256 * 1024;
const IMAGE_TYPES = new Set(["image/png", "image/svg+xml", "image/webp", "image/jpeg", "image/gif", "image/x-icon", "image/vnd.microsoft.icon"]);

export function brandName(cfg: AppConfig): string {
  return cfg.brandName?.trim() || DEFAULT_NAME;
}

function decodeImage(dataUrl: string | undefined): { type: string; bytes: Buffer } | null {
  const m = /^data:([\w.+/-]+);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl ?? "");
  if (!m || !IMAGE_TYPES.has(m[1])) return null;
  return { type: m[1], bytes: Buffer.from(m[2], "base64") };
}

/** Short content hash, so image URLs change (and caches miss) whenever the image does. */
function stamp(dataUrl: string | undefined): string | null {
  return dataUrl ? createHash("sha256").update(dataUrl).digest("hex").slice(0, 10) : null;
}

export function brandingInfo(cfg: AppConfig) {
  const logo = stamp(cfg.brandLogo);
  const favicon = stamp(cfg.brandFavicon);
  return {
    name: brandName(cfg),
    customName: !!cfg.brandName?.trim(),
    logoUrl: logo ? `/branding/logo?v=${logo}` : null,
    faviconUrl: favicon ? `/branding/favicon?v=${favicon}` : null,
  };
}

/** Returns an error message, or null when the value is acceptable (undefined = keep, null = reset). */
function imageError(field: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return `${field} must be an image`;
  const img = decodeImage(value);
  if (!img) return `${field} must be a PNG, SVG, WebP, JPEG, GIF or ICO image`;
  if (img.bytes.length > MAX_IMAGE_BYTES) return `${field} must be at most ${MAX_IMAGE_BYTES / 1024} KB`;
  return null;
}

function sendImage(res: Response, dataUrl: string | undefined): void {
  const img = decodeImage(dataUrl);
  if (!img) {
    res.status(404).end();
    return;
  }
  res.set({
    "Content-Type": img.type,
    "Cache-Control": "public, max-age=31536000, immutable",
    // An uploaded SVG opened on its own must not run scripts on this origin.
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
  res.send(img.bytes);
}

/** Public: the login page and the browser tab need the name and icons before anyone signs in. */
export function publicBrandingRouter(cfg: AppConfig) {
  const router = Router();
  router.get("/api/branding", (_req, res) => {
    res.json(brandingInfo(cfg));
  });
  router.get("/branding/logo", (_req, res) => sendImage(res, cfg.brandLogo));
  router.get("/branding/favicon", (_req, res) => sendImage(res, cfg.brandFavicon));
  return router;
}

/** Behind auth: change the name, logo and favicon. Fields left out are kept; null resets to the default. */
export function brandingSettingsRouter(cfg: AppConfig) {
  const router = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit: 30 });
  router.put("/settings/branding", limiter, async (req, res) => {
    const { name, logo, favicon } = req.body ?? {};
    if (name !== undefined && name !== null && (typeof name !== "string" || name.trim().length > MAX_NAME)) {
      return res.status(400).json({ error: `name must be at most ${MAX_NAME} characters` });
    }
    const error = imageError("logo", logo) ?? imageError("favicon", favicon);
    if (error) return res.status(400).json({ error });
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.brandName = typeof name === "string" && name.trim() ? name.trim() : null;
    if (logo !== undefined) patch.brandLogo = logo;
    if (favicon !== undefined) patch.brandFavicon = favicon;
    await updateConfig(cfg, patch);
    res.json(brandingInfo(cfg));
  });
  return router;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * index.html with the configured name in <title> and the custom favicon in place of the built-in
 * icons, so the tab is right before any script runs. Returns null when the file isn't built.
 */
export function renderIndexHtml(cfg: AppConfig, file: string): string | null {
  let html: string;
  try {
    html = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const info = brandingInfo(cfg);
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtml(info.name)}</title>`);
  if (info.faviconUrl) {
    html = html.replace(/\s*<link rel="(?:icon|apple-touch-icon)"[^>]*>/g, "");
    html = html.replace("</title>", `</title>\n    <link rel="icon" href="${info.faviconUrl}" />\n    <link rel="apple-touch-icon" href="${info.faviconUrl}" />`);
  }
  return html;
}
