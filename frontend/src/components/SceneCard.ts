import { api, type Scene, type SceneStatus } from "../api.js";
import { rememberSkip, type Restore } from "../skipUndo.js";
import { iconPlay, iconPlus, iconMinus } from "../icons.js";
import { navigateToPerformer, navigateToStudio } from "../navigation.js";
import { isGenderShown } from "../genderPrefs.js";
import { isInLibraryMode } from "./Navbar.js";
import type { ScenePreference, ScoreFactor, ScoreFactorKind } from "../../../shared/types.js";

function isWithinLastWeek(releaseDate: string | null): boolean {
  if (!releaseDate) return false;
  const days = (Date.now() - new Date(releaseDate).getTime()) / (24 * 60 * 60 * 1000);
  return days >= 0 && days <= 7;
}

function formatDuration(seconds: number | null): string {
  if (!seconds) return "";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0");
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const PLACEHOLDER_SHADES = ["#2A2D33", "#26292E", "#2E3138"];
function placeholderShade(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = Math.trunc(hash * 31 + id.codePointAt(i)!);
  return PLACEHOLDER_SHADES[Math.abs(hash) % PLACEHOLDER_SHADES.length];
}

function badgeFor(s: Scene, status: SceneStatus | undefined): { text: string; className: string } | undefined {
  switch (status?.kind) {
    case "in-stash":
      return { text: "In Library", className: "badge-in-library" };
    case "monitored":
    case "downloading":
      return { text: "Monitored", className: "badge-monitored" };
    case "previously-added":
      return { text: "Unmonitored", className: "badge-removed" };
    case "skipped":
      return { text: "Skipped", className: "badge-removed" };
  }
  if (s.sourceLabel) return { text: s.sourceLabel, className: "bg-black/75 text-text border border-white/[.12] font-semibold" };
  if (status?.kind === "not-added" && isWithinLastWeek(s.release_date)) return { text: "New", className: "badge-new" };
  return undefined;
}

const DIM_AT_OR_BELOW = 30;

/** Preference Scorer chip: 0 red, 50 neutral, 100 green. */
function renderScoreChip(pref: NonNullable<Scene["preference"]>): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "SceneCard-score";
  chip.textContent = String(pref.score);
  const lean = Math.abs(pref.score - 50) / 50;
  chip.style.background = `hsl(${Math.round(pref.score * 1.2)} ${Math.round(25 + 45 * lean)}% 32%)`;
  const side = pref.score >= 50 ? "Likely add" : "Likely skip";
  chip.setAttribute("aria-label", `${side} (${pref.score}/100): ${pref.reasons.length ? pref.reasons.join(", ") : "not much to go on yet"}`);
  chip.addEventListener("mouseenter", () => showScoreBreakdown(chip, pref));
  chip.addEventListener("mouseleave", hideScoreBreakdown);
  return chip;
}

const MAX_FACTORS_PER_SIDE = 6;
const MAX_UNKNOWN = 8;
let breakdownEl: HTMLDivElement | null = null;

function hideScoreBreakdown(): void {
  breakdownEl?.remove();
  breakdownEl = null;
  window.removeEventListener("scroll", hideScoreBreakdown, true);
}

function factorLabel(f: { kind: ScoreFactorKind; name: string }): string {
  return f.kind === "performer" ? f.name : `${f.kind === "studio" ? "Studio" : "Tag"}: ${f.name}`;
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function factorSection(title: string, factors: ScoreFactor[], colorClass: string): HTMLElement | null {
  if (factors.length === 0) return null;
  const section = el("div", "flex flex-col gap-1");
  section.appendChild(el("div", "text-[10px] uppercase tracking-wide text-text-faint", title));
  for (const f of factors.slice(0, MAX_FACTORS_PER_SIDE)) {
    const row = el("div", "grid grid-cols-[1fr_auto] gap-x-2 items-baseline");
    row.append(
      el("span", "truncate", factorLabel(f)),
      el("span", `tabular-nums font-semibold ${colorClass}`, `${f.points > 0 ? "+" : "−"}${Math.abs(f.points)}`),
      el("span", "col-span-2 text-[10px] text-text-faint", `added ${f.adds}, skipped ${f.skips}`),
    );
    section.appendChild(row);
  }
  const rest = factors.length - MAX_FACTORS_PER_SIDE;
  if (rest > 0) section.appendChild(el("div", "text-[10px] text-text-faint", `+${rest} smaller`));
  return section;
}

function showScoreBreakdown(chip: HTMLElement, pref: ScenePreference): void {
  hideScoreBreakdown();
  const box = el("div", "fixed z-50 w-72 rounded-md bg-surface-3 border border-line shadow-card p-3 text-xs text-text flex flex-col gap-2.5 pointer-events-none") as HTMLDivElement;
  box.appendChild(el("div", "text-sm font-semibold", `${pref.score} · ${pref.score >= 50 ? "Likely add" : "Likely skip"}`));
  const up = pref.factors.filter((f) => f.points > 0);
  const down = pref.factors.filter((f) => f.points < 0);
  const minor = pref.factors.length - up.length - down.length;
  for (const s of [factorSection("Pushed up", up, "text-success"), factorSection("Pulled down", down, "text-danger")]) if (s) box.appendChild(s);
  if (minor > 0) box.appendChild(el("div", "text-[10px] text-text-faint", `${minor} more with under a point of effect`));
  if (pref.unknown.length > 0) {
    const names = pref.unknown.slice(0, MAX_UNKNOWN).map(factorLabel).join(", ");
    const more = pref.unknown.length > MAX_UNKNOWN ? ` +${pref.unknown.length - MAX_UNKNOWN}` : "";
    const u = el("div", "flex flex-col gap-0.5");
    u.append(el("div", "text-[10px] uppercase tracking-wide text-text-faint", "No history yet, not counted"), el("div", "text-muted", names + more));
    box.appendChild(u);
  }
  const ratio = pref.overall.skips > 0 ? Math.round((pref.overall.adds / pref.overall.skips) * 10) / 10 : null;
  const ratioText = ratio !== null ? ` Overall you add about ${ratio} for every skip, so a factor below that leans skip.` : "";
  box.appendChild(
    el(
      "div",
      "text-[10px] text-text-faint border-t border-line pt-2",
      `A scene with nothing known scores ${pref.baseline}; the figures above take it from there to ${pref.score}, give or take rounding.${ratioText}`,
    ),
  );
  document.body.appendChild(box);
  const r = chip.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - b.width, window.innerWidth - b.width - 8));
  const below = r.bottom + 6;
  box.style.left = `${left}px`;
  box.style.top = `${below + b.height > window.innerHeight - 8 ? Math.max(8, r.top - b.height - 6) : below}px`;
  breakdownEl = box;
  window.addEventListener("scroll", hideScoreBreakdown, true);
}

const PREVIEW_DELAY_MS = 1000;
let previewEl: HTMLDivElement | null = null;
let previewTimer: ReturnType<typeof setTimeout> | undefined;

export function hidePreview(): void {
  clearTimeout(previewTimer);
  previewEl?.remove();
  previewEl = null;
  window.removeEventListener("scroll", hidePreview, true);
}

function showPreview(url: string): void {
  const el = document.createElement("div");
  el.className = "fixed inset-0 z-50 flex items-center justify-center pointer-events-none bg-black/60";
  const img = document.createElement("img");
  img.src = url;
  img.className = "block rounded shadow-card object-contain";
  img.style.maxWidth = "90vw";
  img.style.maxHeight = "90vh";
  el.appendChild(img);
  document.body.appendChild(el);
  previewEl = el;

  window.addEventListener("scroll", hidePreview, true);
}

function attachHoverPreview(imageWrap: HTMLElement, url: string, excludeEl?: HTMLElement): void {
  function arm() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => showPreview(url), PREVIEW_DELAY_MS);
  }
  imageWrap.addEventListener("mouseenter", arm);
  imageWrap.addEventListener("mouseleave", hidePreview);
  if (excludeEl) {
    excludeEl.addEventListener("mouseenter", () => {
      clearTimeout(previewTimer);
      hidePreview();
    });
    excludeEl.addEventListener("mouseleave", arm);
  }
}

function hoverButton(title: string, icon: SVGSVGElement, variant: "add" | "skip" | undefined, onClick: () => void | Promise<void>): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.title = title;
  if (variant) btn.classList.add(`action-${variant}`);
  btn.appendChild(icon);
  btn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    hidePreview();
    btn.disabled = true;
    icon.classList.add("animate-spin");
    await onClick();
  });
  return btn;
}

function renderHoverActions(s: Scene, status: SceneStatus | undefined, onStatusChange: () => void, onRemove: () => Restore | void): HTMLElement | undefined {
  if (!status) return undefined;
  const buttons: HTMLButtonElement[] = [];
  const afterAdd = isInLibraryMode() ? onStatusChange : onRemove;

  if (status.kind === "in-stash") {
    buttons.push(
      hoverButton("Play in local Stash", iconPlay(), undefined, () => {
        window.open(status.localUrl, "_blank", "noopener");
      }),
    );
  } else {
    if (status.kind === "monitored") {
      buttons.push(
        hoverButton("Unmonitor", iconMinus(), "skip", async () => {
          await api.setMonitored(status.movieId, false);
          onStatusChange();
        }),
      );
    } else if ((status.kind === "not-added" && status.whisparrConfigured) || status.kind === "previously-added") {
      buttons.push(
        hoverButton("Skip — permanently dismiss this scene", iconMinus(), "skip", async () => {
          await api.ignoreScene(s.id);
          rememberSkip(s.id, onRemove());
        }),
      );
    }

    if ((status.kind === "not-added" && status.whisparrConfigured) || status.kind === "skipped") {
      buttons.push(
        hoverButton(status.kind === "skipped" ? "Un-skip and add" : "Add Scene", iconPlus(), "add", async () => {
          await api.addToWhisparr(s.id);
          afterAdd();
        }),
      );
    } else if (status.kind === "previously-added") {
      buttons.push(
        hoverButton("Re-enable monitoring", iconPlus(), "add", async () => {
          await api.setMonitored(status.movieId, true);
          afterAdd();
        }),
      );
    }
  }

  if (buttons.length === 0) return undefined;
  const hover = document.createElement("div");
  hover.className = "SceneCard-hover";
  for (const b of buttons) hover.appendChild(b);
  return hover;
}

export function renderSceneCard(s: Scene, status: SceneStatus | undefined, onStatusChange: () => void, onRemove: () => Restore | void): HTMLElement {
  const card = document.createElement("div");
  card.className = "group relative bg-surface rounded-lg shadow-card overflow-hidden flex flex-col transition-shadow duration-150 ease-out hover:shadow-[0_2px_4px_rgba(0,0,0,.4),0_8px_24px_rgba(0,0,0,.5)]";

  if (s.preference) {
    card.appendChild(renderScoreChip(s.preference));
    if (s.preference.score <= DIM_AT_OR_BELOW) card.classList.add("opacity-50", "hover:opacity-100");
  }

  const badge = badgeFor(s, status);
  if (badge) {
    const el = document.createElement("span");
    el.className = `SceneCard-badge ${badge.className}`;
    el.textContent = badge.text;
    card.appendChild(el);
  }

  const imageWrap = document.createElement("a");
  imageWrap.className = "relative block aspect-video bg-navbar";
  imageWrap.href = `https://stashdb.org/scenes/${s.id}`;
  imageWrap.target = "_blank";
  const hover = renderHoverActions(s, status, onStatusChange, onRemove);
  const image = s.images[0];
  if (image) {
    const img = document.createElement("img");
    img.className = "SceneCard-image w-full h-full object-cover object-top block";
    img.loading = "lazy";
    img.decoding = "async";
    img.src = image.url;
    img.alt = "";
    imageWrap.appendChild(img);
    attachHoverPreview(imageWrap, image.url, hover);
  } else {
    imageWrap.style.background = placeholderShade(s.id);
  }
  if (s.duration) {
    const duration = document.createElement("span");
    duration.className = "SceneCard-duration";
    duration.textContent = formatDuration(s.duration);
    imageWrap.appendChild(duration);
  }
  if (hover) imageWrap.appendChild(hover);
  card.appendChild(imageWrap);

  const footer = document.createElement("div");
  footer.className = "p-3 text-xs";

  const title = document.createElement("a");
  title.className = "SceneCard-text block font-semibold whitespace-nowrap overflow-hidden text-ellipsis hover:text-link";
  title.textContent = s.title ?? "(untitled)";
  title.href = `https://stashdb.org/scenes/${s.id}`;
  title.target = "_blank";
  footer.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "text-muted flex justify-between mt-1";
  const studio = s.studio?.id
    ? document.createElement("button")
    : document.createElement("span");
  studio.className = "SceneCard-text overflow-hidden text-ellipsis whitespace-nowrap";
  studio.textContent = s.studio?.name ?? "";
  if (studio instanceof HTMLButtonElement) {
    studio.type = "button";
    studio.className += " bg-transparent border-0 p-0 text-inherit cursor-pointer hover:text-link";
    studio.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      navigateToStudio(s.studio!.id);
    });
  }
  meta.appendChild(studio);
  const date = document.createElement("strong");
  date.className = "sfw-text";
  date.textContent = s.release_date ?? "";
  meta.appendChild(date);
  footer.appendChild(meta);

  const shownPerformers = s.performers.filter((p) => isGenderShown(p.performer.gender));
  if (shownPerformers.length > 0) {
    const performersRow = document.createElement("div");
    performersRow.className = "sfw-text text-muted mt-1 overflow-hidden text-ellipsis whitespace-nowrap";
    shownPerformers.forEach((p, i) => {
      if (i > 0) performersRow.appendChild(document.createTextNode(", "));
      const link = document.createElement("button");
      link.type = "button";
      link.className = "hover:text-link bg-transparent border-0 p-0 text-inherit cursor-pointer";
      link.textContent = p.performer.name;
      link.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        navigateToPerformer(p.performer.id);
      });
      performersRow.appendChild(link);
    });
    footer.appendChild(performersRow);
  }

  card.appendChild(footer);
  return card;
}
