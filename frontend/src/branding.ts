import { api, type Branding } from "./api.js";

let current: Branding = { name: "Stash Scout", customName: false, logoUrl: null, faviconUrl: null };

/** Loaded once at startup (the endpoint is public, so it works on the login page too). */
export async function loadBranding(): Promise<void> {
  try {
    current = await api.branding();
  } catch {
    // Keep the defaults: a missing name or logo shouldn't stop the app from starting.
  }
  document.title = current.name;
}

export function branding(): Branding {
  return current;
}

export function setBranding(next: Branding): void {
  current = next;
  document.title = next.name;
  for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="icon"], link[rel="apple-touch-icon"]')) {
    if (next.faviconUrl) link.href = next.faviconUrl;
    else link.href = link.rel === "apple-touch-icon" ? "/apple-touch-icon.png" : link.type === "image/svg+xml" ? "/favicon.svg" : "/favicon-32.png";
  }
}

export function appName(): string {
  return current.name;
}

/** The custom logo as an <img>, or null when none is set (callers then draw their built-in mark). */
export function customLogo(className: string): HTMLImageElement | null {
  if (!current.logoUrl) return null;
  const img = document.createElement("img");
  img.src = current.logoUrl;
  img.alt = "";
  img.className = className;
  return img;
}
