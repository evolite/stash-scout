import { api, type Scene, type SceneStatus } from "../api.js";
import { rememberSkip, type Restore } from "../skipUndo.js";
import { iconPlay, iconPlus, iconMinus } from "../icons.js";
import { navigateToPerformer, navigateToStudio } from "../navigation.js";
import { isGenderShown } from "../genderPrefs.js";
import { isInLibraryMode } from "./Navbar.js";
import type { ScenePreference, ScoreFactor } from "../../../shared/types.js";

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

/** Phones and tablets: no hover, so the score breakdown opens on a tap and the image preview is off. */
const NO_HOVER = matchMedia("(hover: none)");

/** Preference Scorer chip: 0 red, 50 neutral, 100 green. */
function renderScoreChip(pref: NonNullable<Scene["preference"]>): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "SceneCard-score";
  chip.textContent = String(pref.score);
  const lean = Math.abs(pref.score - 50) / 50;
  chip.style.background = `hsl(${Math.round(pref.score * 1.2)} ${Math.round(25 + 45 * lean)}% 32%)`;
  const side = pref.score >= 50 ? "Likely add" : "Likely skip";
  chip.setAttribute("aria-label", `${side} (${pref.score}/100): ${pref.reasons.length ? pref.reasons.join(", ") : "not much to go on yet"}`);
  if (NO_HOVER.matches) {
    chip.addEventListener("click", (e) => {
      e.stopPropagation();
      if (breakdownFor === chip) hideScoreBreakdown();
      else showScoreBreakdown(chip, pref);
    });
  } else {
    chip.addEventListener("mouseenter", () => showScoreBreakdown(chip, pref));
    chip.addEventListener("mouseleave", hideScoreBreakdown);
  }
  return chip;
}

const MAX_FACTORS_PER_SIDE = 3;
let breakdownEl: HTMLDivElement | null = null;
let breakdownFor: HTMLElement | null = null;

function hideScoreBreakdown(): void {
  breakdownEl?.remove();
  breakdownEl = null;
  breakdownFor = null;
  window.removeEventListener("scroll", hideScoreBreakdown, true);
  document.removeEventListener("pointerdown", tapAway, true);
}

function tapAway(e: Event): void {
  if (e.target !== breakdownFor) hideScoreBreakdown();
}

function el(tag: string, className: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function looksText(f: ScoreFactor): string | null {
  if (!f.looks) return null;
  return f.points > 0 ? "new face, your type" : "new face, not your usual type";
}

function factorRow(f: ScoreFactor): HTMLElement {
  const row = el("div", "grid grid-cols-[1fr_2.25rem] gap-x-2 items-baseline");
  row.append(
    el("span", "font-medium truncate", f.kind === "studio" ? `${f.name} (studio)` : f.name),
    el("span", `tabular-nums text-right font-semibold ${f.points > 0 ? "text-success" : "text-danger"}`, `${f.points > 0 ? "+" : "−"}${Math.abs(f.points)}`),
  );
  const detail = [
    f.rating !== undefined ? `★ ${f.rating}` : null,
    f.favorite ? "♥ favourite" : null,
    looksText(f),
    f.adds + f.skips > 0 ? `${f.adds} added, ${f.skips} skipped` : null,
  ].filter(Boolean);
  if (detail.length > 0) row.appendChild(el("span", "col-span-2 text-[10px] text-text-faint truncate", detail.join(" · ")));
  return row;
}

function showScoreBreakdown(chip: HTMLElement, pref: ScenePreference): void {
  hideScoreBreakdown();
  const box = el("div", "fixed z-50 w-60 rounded-md bg-surface-3 border border-line shadow-card px-3 py-2 text-xs text-text flex flex-col gap-1.5 pointer-events-none") as HTMLDivElement;
  const head = el("div", "flex items-baseline justify-between mb-0.5");
  head.append(el("span", "font-semibold", `${pref.score} · ${pref.score >= 50 ? "Likely add" : "Likely skip"}`));
  box.appendChild(head);
  const up = pref.factors.filter((f) => f.points > 0).slice(0, MAX_FACTORS_PER_SIDE);
  const down = pref.factors.filter((f) => f.points < 0).slice(0, MAX_FACTORS_PER_SIDE);
  for (const f of [...up, ...down]) box.appendChild(factorRow(f));
  if (pref.unknown.length > 0) box.appendChild(el("div", "text-[10px] text-text-faint truncate", `No opinion yet: ${pref.unknown.map((u) => u.name).join(", ")}`));
  document.body.appendChild(box);
  const r = chip.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  const left = Math.max(8, Math.min(r.right - b.width, window.innerWidth - b.width - 8));
  const below = r.bottom + 6;
  box.style.left = `${left}px`;
  box.style.top = `${below + b.height > window.innerHeight - 8 ? Math.max(8, r.top - b.height - 6) : below}px`;
  breakdownEl = box;
  breakdownFor = chip;
  window.addEventListener("scroll", hideScoreBreakdown, true);
  if (NO_HOVER.matches) document.addEventListener("pointerdown", tapAway, true);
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
  if (NO_HOVER.matches) return;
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

/** Unmonitor a monitored scene, or skip one that isn't added. */
function removeButton(s: Scene, status: SceneStatus, onStatusChange: () => void, onRemove: () => Restore | void): HTMLButtonElement | undefined {
  if (status.kind === "monitored") {
    return hoverButton("Unmonitor", iconMinus(), "skip", async () => {
      await api.setMonitored(status.movieId, false, s.preference?.score);
      onStatusChange();
    });
  }
  if ((status.kind === "not-added" && status.whisparrConfigured) || status.kind === "previously-added") {
    return hoverButton("Skip — permanently dismiss this scene", iconMinus(), "skip", async () => {
      await api.ignoreScene(s.id, s.preference?.score);
      rememberSkip(s.id, onRemove());
    });
  }
  return undefined;
}

/** Add a scene, un-skip a skipped one, or re-monitor a previously added one. */
function addButton(s: Scene, status: SceneStatus, afterAdd: () => void): HTMLButtonElement | undefined {
  if ((status.kind === "not-added" && status.whisparrConfigured) || status.kind === "skipped") {
    return hoverButton(status.kind === "skipped" ? "Un-skip and add" : "Add Scene", iconPlus(), "add", async () => {
      await api.addToWhisparr(s.id, s.preference?.score);
      afterAdd();
    });
  }
  if (status.kind === "previously-added") {
    return hoverButton("Re-enable monitoring", iconPlus(), "add", async () => {
      await api.setMonitored(status.movieId, true, s.preference?.score);
      afterAdd();
    });
  }
  return undefined;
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
    const remove = removeButton(s, status, onStatusChange, onRemove);
    const add = addButton(s, status, afterAdd);
    if (remove) buttons.push(remove);
    if (add) buttons.push(add);
  }

  if (buttons.length === 0) return undefined;
  const hover = document.createElement("div");
  hover.className = "SceneCard-hover";
  for (const b of buttons) hover.appendChild(b);
  return hover;
}

/** The score chip (top right) and status badge (top left). */
function appendCorners(card: HTMLElement, s: Scene, status: SceneStatus | undefined): void {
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
}

export function renderSceneCard(s: Scene, status: SceneStatus | undefined, onStatusChange: () => void, onRemove: () => Restore | void): HTMLElement {
  const card = document.createElement("div");
  card.dataset.ss = "scene-card";
  card.className = "group relative bg-surface rounded-lg shadow-card overflow-hidden flex flex-col transition-shadow duration-150 ease-out hover:shadow-[0_2px_4px_rgba(0,0,0,.4),0_8px_24px_rgba(0,0,0,.5)]";

  appendCorners(card, s, status);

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
  footer.className = "p-2 sm:p-3 text-xs";

  const title = document.createElement("a");
  title.className = "SceneCard-text block font-semibold line-clamp-2 break-words sm:line-clamp-1 sm:break-normal hover:text-link";
  title.textContent = s.title ?? "(untitled)";
  title.href = `https://stashdb.org/scenes/${s.id}`;
  title.target = "_blank";
  footer.appendChild(title);

  const meta = document.createElement("div");
  meta.className = "text-muted flex flex-wrap justify-between gap-x-2 mt-1";
  const studio = s.studio?.id
    ? document.createElement("button")
    : document.createElement("span");
  studio.className = "SceneCard-text min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap";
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
