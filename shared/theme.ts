/**
 * Theme: a color preset, an accent and custom CSS, on top of the --sd-* tokens in
 * frontend/src/brand/slashdir.css. The server serves the result as /theme.css; Settings › Theme
 * uses the same code for its live preview. Theme authors: see docs/theming.md.
 */

/** Bumped when an --sd-* token or data-ss hook is renamed or removed; exposed as html[data-theme-api]. */
export const THEME_API_VERSION = 1;
export const CUSTOM_CSS_MAX = 100_000;

export type PresetId = "vesper" | "classic" | "midnight" | "oled";

export interface Theme {
  preset: PresetId;
  /** #rrggbb; null keeps the preset's accent. */
  accent: string | null;
  customCss: string;
}

export const DEFAULT_THEME: Theme = { preset: "vesper", accent: null, customCss: "" };

interface Preset {
  label: string;
  /** --sd-* overrides (without the prefix); the default preset overrides nothing. */
  vars: Record<string, string>;
  /** Background, raised surface and accent, for the picker's swatches. */
  swatch: [string, string, string];
}

export const PRESETS: Record<PresetId, Preset> = {
  vesper: { label: "Vesper", vars: {}, swatch: ["#110F1A", "#221E33", "#B49BFF"] },
  classic: {
    label: "Classic",
    vars: {
      bg: "#1A1D21", surface: "#212529", raised: "#2B2F33", line: "#383E44", text: "#E9ECEF", muted: "#ADB5BD",
      accent: "#5C8ACA", "on-accent": "#FFFFFF", "status-ok": "#0F9960", "status-warn": "#D9822B", "status-down": "#DB3737",
      "font-sans": '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      "radius-sm": "4px", "radius-md": "12px",
    },
    swatch: ["#1A1D21", "#2B2F33", "#5C8ACA"],
  },
  midnight: {
    label: "Midnight",
    vars: { bg: "#0D1117", surface: "#161B22", raised: "#21262D", line: "#30363D", text: "#E6EDF3", muted: "#8B949E", accent: "#58A6FF", "on-accent": "#0D1117" },
    swatch: ["#0D1117", "#21262D", "#58A6FF"],
  },
  oled: {
    label: "OLED Black",
    vars: { bg: "#000000", surface: "#0A0A0A", raised: "#161616", line: "#262626", text: "#F5F5F5", muted: "#A3A3A3" },
    swatch: ["#000000", "#161616", "#B49BFF"],
  },
};

/** Vesper's values, for the few places that need a literal color (theme-color, manifest). */
const BASE = { bg: "#110F1A", accent: "#B49BFF" };

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Checks a partial update (fields left out are kept); returns the merged theme or an error message. */
export function mergeTheme(current: Theme, patch: Record<string, unknown>): Theme | { error: string } {
  const next = { ...current };
  if (patch.preset !== undefined) {
    if (typeof patch.preset !== "string" || !Object.hasOwn(PRESETS, patch.preset)) return { error: "Unknown preset" };
    next.preset = patch.preset as PresetId;
  }
  if (patch.accent !== undefined) {
    if (patch.accent !== null && (typeof patch.accent !== "string" || !HEX.test(patch.accent))) return { error: "Accent must be a #rrggbb color" };
    next.accent = patch.accent;
  }
  if (patch.customCss !== undefined) {
    if (typeof patch.customCss !== "string") return { error: "Custom CSS must be text" };
    if (patch.customCss.length > CUSTOM_CSS_MAX) return { error: "Custom CSS is limited to 100 KB" };
    next.customCss = patch.customCss;
  }
  return next;
}

/** Fills in anything missing or invalid in a stored value, e.g. one saved by an older version. */
export function normalizeTheme(stored: unknown): Theme {
  if (!stored || typeof stored !== "object") return { ...DEFAULT_THEME };
  const merged = mergeTheme(DEFAULT_THEME, stored as Record<string, unknown>);
  return "error" in merged ? { ...DEFAULT_THEME } : merged;
}

/** Dark text on a light accent, white on a dark one (WCAG relative luminance). */
function onAccent(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.25 ? "#110F1A" : "#FFFFFF";
}

export function themeVars(t: Theme): Record<string, string> {
  const vars = { ...PRESETS[t.preset].vars };
  if (t.accent) {
    vars.accent = t.accent;
    vars["on-accent"] = onAccent(t.accent);
  }
  return vars;
}

/**
 * The stylesheet loaded after the app's own. The app's rules live in cascade layers and this
 * file doesn't, so anything in it wins without !important.
 */
export function themeCss(t: Theme): string {
  const decls = Object.entries(themeVars(t)).map(([k, v]) => `  --sd-${k}: ${v};`);
  const root = decls.length ? `:root {\n${decls.join("\n")}\n}\n` : "";
  const custom = t.customCss.trim() ? `\n/* Custom CSS */\n${t.customCss}\n` : "";
  const accent = t.accent ? `, accent ${t.accent}` : "";
  return `/* Theme: ${t.preset}${accent} */\n${root}${custom}`;
}

export function themeBackground(t: Theme): string {
  return PRESETS[t.preset].vars.bg ?? BASE.bg;
}

export function themeAccent(t: Theme): string {
  return t.accent ?? PRESETS[t.preset].vars.accent ?? BASE.accent;
}
