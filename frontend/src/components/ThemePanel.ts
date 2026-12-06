import { api } from "../api.js";
import { PRESETS, DEFAULT_THEME, CUSTOM_CSS_MAX, themeCss, themeAccent, type PresetId, type Theme } from "../../../shared/theme.js";

const SMALL_BTN = "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs transition disabled:opacity-40";
const DOCS_URL = "https://github.com/evolite/stash-scout/blob/main/docs/theming.md";
const PREVIEW_ID = "ss-theme-preview";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function themeLink(): HTMLLinkElement | null {
  return document.querySelector<HTMLLinkElement>("link[data-ss-theme]");
}

/** Shows `t` in place of the saved theme until it is saved or discarded. */
function preview(t: Theme | null): void {
  let style = document.getElementById(PREVIEW_ID) as HTMLStyleElement | null;
  const link = themeLink();
  if (!t) {
    style?.remove();
    if (link) link.disabled = false;
    return;
  }
  if (!style) {
    style = el("style", "");
    style.id = PREVIEW_ID;
    document.head.appendChild(style);
  }
  // The saved theme is switched off rather than layered under, so a preset with fewer overrides shows as itself.
  if (link) link.disabled = true;
  style.textContent = themeCss(t);
}

/** Swaps in the freshly saved /theme.css, then drops the preview once it has loaded (no flash between). */
function applySaved(): void {
  const old = themeLink();
  const link = el("link", "");
  link.rel = "stylesheet";
  link.href = `/theme.css?t=${Date.now()}`;
  link.dataset.ssTheme = "";
  link.addEventListener("load", () => {
    old?.remove();
    preview(null);
  });
  document.head.appendChild(link);
}

/** Settings > Theme: color preset, accent and custom CSS for the whole instance. Saves on its own. */
export function renderThemePanel(): HTMLElement {
  const panel = el("div", "p-4 sm:p-5 flex flex-col gap-3");
  const title = el("h3", "m-0 text-sm font-semibold", "Theme");
  const hint = el("p", "m-0 text-xs text-muted", "Colors and custom CSS for everyone using this instance, the login page included. Changes show as a preview until saved.");
  panel.append(title, hint);

  if (document.querySelector('meta[name="ss-safe-mode"]')) {
    panel.appendChild(
      el("p", "m-0 text-xs text-amber", "Safe mode: the saved theme is switched off for this page load. Fix or clear the custom CSS below, save, then reload without ?safe=1."),
    );
  }

  const loading = el("p", "m-0 text-xs text-muted", "Loading…");
  panel.appendChild(loading);

  void api.theme().then(
    (saved) => {
      loading.remove();
      build(panel, saved);
    },
    (err: Error) => {
      loading.className = "m-0 text-xs text-amber";
      loading.textContent = err.message;
    },
  );
  return panel;
}

function build(panel: HTMLElement, initial: Theme): void {
  let saved = initial;
  let draft = { ...initial };

  // Preset swatches
  const presetRow = el("div", "SettingsField");
  presetRow.appendChild(el("span", "", "Preset"));
  const presetList = el("div", "flex flex-wrap gap-2");
  presetList.setAttribute("role", "radiogroup");
  presetList.setAttribute("aria-label", "Preset");
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const [id, p] of Object.entries(PRESETS) as [PresetId, (typeof PRESETS)[PresetId]][]) {
    const b = el("button", "");
    b.type = "button";
    b.setAttribute("role", "radio");
    const dots = el("span", "flex -space-x-1");
    for (const color of p.swatch) {
      const dot = el("span", "inline-block h-3.5 w-3.5 rounded-full ring-1 ring-black/40");
      dot.style.background = color;
      dots.appendChild(dot);
    }
    b.append(dots, el("span", "", p.label));
    b.addEventListener("click", () => update({ preset: id }));
    presetButtons.set(id, b);
    presetList.appendChild(b);
  }
  presetRow.appendChild(presetList);

  // Accent
  const accentRow = el("div", "SettingsField");
  accentRow.appendChild(el("span", "", "Accent"));
  const accentControls = el("div", "flex flex-wrap items-center gap-2");
  const accentInput = el("input", "cursor-pointer");
  accentInput.type = "color";
  accentInput.style.cssText = "width:3rem;height:2rem;padding:2px";
  accentInput.setAttribute("aria-label", "Accent color");
  const accentReset = el("button", SMALL_BTN, "Use the preset's");
  accentReset.type = "button";
  const accentNote = el("span", "text-xs text-muted");
  accentControls.append(accentInput, accentReset, accentNote);
  accentRow.appendChild(accentControls);
  accentInput.addEventListener("input", () => update({ accent: accentInput.value.toUpperCase() }));
  accentReset.addEventListener("click", () => update({ accent: null }));

  // Custom CSS
  const cssLabel = el("div", "flex flex-wrap items-baseline justify-between gap-2");
  cssLabel.appendChild(el("span", "text-xs text-muted", "Custom CSS"));
  const docs = el("a", "text-xs text-link", "Variables and hooks →");
  docs.href = DOCS_URL;
  docs.target = "_blank";
  docs.rel = "noopener noreferrer";
  cssLabel.appendChild(docs);
  const cssInput = el("textarea", "w-full min-h-48 text-xs leading-relaxed");
  cssInput.style.fontFamily = "var(--sd-font-mono)";
  cssInput.spellcheck = false;
  cssInput.maxLength = CUSTOM_CSS_MAX;
  cssInput.placeholder = ":root {\n  --sd-accent: #FF8FB8;\n  --sd-radius-md: 4px;\n}\n\n[data-ss=\"scene-card\"] {\n  box-shadow: none;\n}";
  cssInput.setAttribute("aria-label", "Custom CSS");
  cssInput.addEventListener("input", () => update({ customCss: cssInput.value }));
  const cssHint = el(
    "p",
    "m-0 text-xs text-muted",
    "Loaded after the app's own styles, so it wins without !important. Paste a shared theme, or pull one in with @import url(…). If it breaks the page, open it with ?safe=1 to get back here.",
  );

  // Footer
  const footer = el("div", "flex flex-wrap items-center justify-between gap-2");
  const status = el("span", "text-xs text-muted");
  const actions = el("div", "flex items-center gap-2");
  const discard = el("button", SMALL_BTN, "Discard");
  discard.type = "button";
  const resetAll = el("button", SMALL_BTN, "Reset to default");
  resetAll.type = "button";
  const save = el("button", "bg-accent text-on-accent rounded px-4 py-2 text-sm font-medium hover:brightness-110 transition disabled:opacity-40 disabled:cursor-default disabled:hover:brightness-100", "Save theme");
  save.type = "button";
  actions.append(resetAll, discard, save);
  footer.append(status, actions);

  function isDirty(): boolean {
    return draft.preset !== saved.preset || draft.accent !== saved.accent || draft.customCss !== saved.customCss;
  }

  function show(): void {
    for (const [id, b] of presetButtons) {
      const on = id === draft.preset;
      b.className = `flex items-center gap-2 rounded px-2.5 py-1.5 text-xs transition border ${on ? "border-accent bg-accent-dim text-text" : "border-line text-muted hover:text-text hover:bg-white/5"}`;
      b.setAttribute("aria-checked", String(on));
    }
    accentInput.value = themeAccent(draft).toLowerCase();
    accentReset.disabled = draft.accent === null;
    accentNote.textContent = draft.accent ? "" : `From ${PRESETS[draft.preset].label}`;
    if (cssInput.value !== draft.customCss) cssInput.value = draft.customCss;
    const dirty = isDirty();
    save.disabled = !dirty;
    discard.disabled = !dirty;
    resetAll.disabled = draft.preset === DEFAULT_THEME.preset && draft.accent === null && draft.customCss === "";
    if (dirty) {
      status.className = "text-xs text-muted";
      status.textContent = "Previewing unsaved changes";
    }
  }

  function update(patch: Partial<Theme>): void {
    draft = { ...draft, ...patch };
    preview(isDirty() ? draft : null);
    show();
  }

  discard.addEventListener("click", () => {
    update({ ...saved });
    status.textContent = "";
  });
  resetAll.addEventListener("click", () => update({ ...DEFAULT_THEME }));

  save.addEventListener("click", async () => {
    save.disabled = true;
    save.textContent = "Saving…";
    try {
      saved = await api.updateTheme(draft);
      draft = { ...saved };
      applySaved();
      status.className = "text-xs text-muted";
      status.textContent = "Saved ✓";
    } catch (err) {
      status.className = "text-xs text-amber";
      status.textContent = (err as Error).message;
    }
    save.textContent = "Save theme";
    show();
  });

  show();
  panel.append(presetRow, accentRow, cssLabel, cssInput, cssHint, footer);
}
