import { api } from "../api.js";
import { appName, customLogo } from "../branding.js";
import { iconBookmark, iconBuilding, iconChart, iconFeed, iconFilm, iconMenu, iconPerson, iconUndo } from "../icons.js";
import { restoreSkipped } from "../skipUndo.js";

export type Tab = "browse" | "subscribed" | "subscriptions" | "performers" | "studios" | "stats" | "settings";

const LEFT_TABS: { id: Tab; label: string; short: string; icon: () => SVGSVGElement }[] = [
  { id: "subscribed", label: "Feed", short: "Feed", icon: iconFeed },
  { id: "subscriptions", label: "Subscriptions", short: "Subs", icon: iconBookmark },
  { id: "browse", label: "Scenes", short: "Scenes", icon: iconFilm },
  { id: "performers", label: "Performers", short: "People", icon: iconPerson },
  { id: "studios", label: "Studios", short: "Studios", icon: iconBuilding },
  { id: "stats", label: "Stats", short: "Stats", icon: iconChart },
];

const TAB_BASE = "flex items-center h-8 px-2.5 xl:px-3 rounded text-sm font-medium transition-colors duration-150";
const TAB_ACTIVE = TAB_BASE + " bg-surface-2 text-text";
const TAB_INACTIVE = TAB_BASE + " text-muted hover:text-text hover:bg-surface-2/60";

function renderTabs(tabs: { id: Tab; label: string }[], active: Tab, onSelect: (tab: Tab) => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "flex gap-1 h-full items-center";
  wrap.dataset.ss = "tabs";
  for (const tab of tabs) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = tab.id === active ? TAB_ACTIVE : TAB_INACTIVE;
    el.setAttribute("aria-current", tab.id === active ? "page" : "false");
    el.textContent = tab.label;
    el.addEventListener("click", () => onSelect(tab.id));
    wrap.appendChild(el);
  }
  return wrap;
}

const UTILITY_TAB_BASE = "flex items-center gap-1.5 h-8 px-2.5 xl:px-3 rounded text-sm transition-colors duration-150";
const UTILITY_TAB_ACTIVE = UTILITY_TAB_BASE + " bg-surface-2 text-muted";
const UTILITY_TAB_INACTIVE = UTILITY_TAB_BASE + " text-text-faint hover:text-muted hover:bg-surface-2/60";

function renderSettingsTab(active: Tab, onSelect: (tab: Tab) => void): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  const isActive = active === "settings";
  el.className = isActive ? UTILITY_TAB_ACTIVE : UTILITY_TAB_INACTIVE;
  el.setAttribute("aria-current", isActive ? "page" : "false");
  el.appendChild(iconGear());
  el.appendChild(document.createTextNode("Settings"));
  el.addEventListener("click", () => onSelect("settings"));
  return el;
}

function iconGear(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "13");
  svg.setAttribute("height", "13");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("aria-hidden", "true");
  const circle = document.createElementNS(NS, "circle");
  circle.setAttribute("cx", "8");
  circle.setAttribute("cy", "8");
  circle.setAttribute("r", "2.25");
  svg.appendChild(circle);
  const path = document.createElementNS(NS, "path");
  path.setAttribute(
    "d",
    "M8 1.5v1.4M8 13.1v1.4M14.5 8h-1.4M2.9 8H1.5M12.5 3.5l-1 1M4.5 11.5l-1 1M12.5 12.5l-1-1M4.5 4.5l-1-1",
  );
  path.setAttribute("stroke-linecap", "round");
  svg.appendChild(path);
  return svg;
}

function renderLogoMark(): SVGSVGElement {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  // A 22px slot like a custom logo's, padded so the glass itself stays ~18px; keeps the name's edge fixed.
  svg.setAttribute("viewBox", "-2 -2 28 28");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("text-accent");
  const circle = document.createElementNS(NS, "circle");
  circle.setAttribute("cx", "10");
  circle.setAttribute("cy", "10");
  circle.setAttribute("r", "6");
  svg.appendChild(circle);
  const line = document.createElementNS(NS, "line");
  line.setAttribute("x1", "15");
  line.setAttribute("y1", "15");
  line.setAttribute("x2", "20.5");
  line.setAttribute("y2", "20.5");
  svg.appendChild(line);
  return svg;
}

const SFW_KEY = "sfwMode";

function isSfwMode(): boolean {
  return localStorage.getItem(SFW_KEY) === "1";
}

export function setSfwMode(on: boolean): void {
  localStorage.setItem(SFW_KEY, on ? "1" : "0");
  document.documentElement.classList.toggle("sfw", on);
}

setSfwMode(__DEV_INSTANCE__ || isSfwMode());

let localStashRootUrl = "";
let whisparrBaseUrl = "";
async function loadNavbarConfig(): Promise<void> {
  try {
    const cfg = await api.getConfig();
    localStashRootUrl = cfg.localStashRootUrl ?? "";
    whisparrBaseUrl = cfg.whisparrBaseUrl ?? "";
    refreshStashLinks();
    refreshBadgeVisibility();
    void refreshDownloadingBadges();
  } catch {
    /* ignore */
  }
}
void loadNavbarConfig();

const IN_LIBRARY_KEY = "inLibraryMode";

let inLibraryCache: boolean | undefined;
export function isInLibraryMode(): boolean {
  inLibraryCache ??= localStorage.getItem(IN_LIBRARY_KEY) === "1";
  return inLibraryCache;
}

function setInLibraryMode(on: boolean): void {
  inLibraryCache = on;
  localStorage.setItem(IN_LIBRARY_KEY, on ? "1" : "0");
}

const STASH_ICON_SRC = "/brand/stash.ico";
const STASH_COLOR = "#c98f5e";
const WHISPARR_ICON_SRC = "/brand/whisparr.png";
const WHISPARR_COLOR = "#ff69b4";

const BRAND_PILL_BASE =
  "flex-col justify-center gap-1 h-8 px-3 rounded text-sm text-text-faint no-underline hover:no-underline " +
  "hover:text-muted hover:bg-surface-2/60 hover:-translate-y-0.5 transition duration-150";

function brandIcon(src: string, alt: string): HTMLImageElement {
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt;
  img.width = 16;
  img.height = 16;
  img.className = "rounded-sm";
  return img;
}

const DOWNLOADING_POLL_MS = 20_000;

/** The desktop bar and the mobile menu each carry a copy of the Whisparr badge and the Stash link. */
let badges: HTMLAnchorElement[] = [];

function refreshBadgeVisibility(): void {
  badges.forEach(refreshBadge);
}

function refreshBadge(badge: HTMLAnchorElement): void {
  if (!whisparrBaseUrl) {
    badge.classList.add("hidden");
    badge.classList.remove("flex");
    return;
  }
  badge.href = whisparrBaseUrl;
  badge.target = "_blank";
  badge.rel = "noopener";
  const label = badge.querySelector<HTMLElement>(".js-dl-label")!;
  label.style.color = WHISPARR_COLOR;
  if (!label.textContent) label.textContent = "Whisparr";
  badge.classList.remove("hidden");
  badge.classList.add("flex");
}

async function refreshDownloadingBadges(): Promise<void> {
  if (badges.length === 0 || !whisparrBaseUrl || document.hidden) return;
  try {
    const stats = await api.stats();
    badges.forEach((badge) => showDownloading(badge, stats));
  } catch {
    /* ignore */
  }
}

function showDownloading(badge: HTMLAnchorElement, stats: { downloading: number; downloadProgress?: number | null }): void {
  const label = badge.querySelector<HTMLElement>(".js-dl-label")!;
  const donut = badge.querySelector<HTMLElement>(".js-dl-donut")!;
  const icon = badge.querySelector<HTMLElement>(".js-dl-icon")!;
  if (stats.downloading > 0) {
    label.textContent = `${stats.downloading} downloading`;
    const pct = Math.max(0, Math.min(100, stats.downloadProgress ?? 0));
    donut.style.background = `conic-gradient(${WHISPARR_COLOR} ${pct}%, rgba(255,255,255,0.15) 0)`;
    donut.classList.remove("hidden");
    icon.classList.add("hidden");
  } else {
    label.textContent = "Whisparr";
    donut.classList.add("hidden");
    icon.classList.remove("hidden");
  }
}

setInterval(refreshDownloadingBadges, DOWNLOADING_POLL_MS);

/** `labelClass` lets the desktop bar show only the icon on small laptops. */
function renderDownloadingBadge(labelClass = ""): HTMLElement {
  const badge = document.createElement("a");
  badge.title = "Whisparr";
  badge.className = `hidden js-downloading-badge ${BRAND_PILL_BASE}`;

  const row = document.createElement("span");
  row.className = "flex items-center gap-1.5";
  const icon = brandIcon(WHISPARR_ICON_SRC, "Whisparr");
  icon.classList.add("js-dl-icon");
  row.appendChild(icon);

  const donut = document.createElement("span");
  donut.className = "js-dl-donut hidden h-4 w-4 shrink-0 self-center rounded-full";
  const hole = "radial-gradient(closest-side, transparent 62%, #000 63%)";
  donut.style.setProperty("mask", hole);
  donut.style.setProperty("-webkit-mask", hole);
  row.appendChild(donut);

  const label = document.createElement("span");
  label.className = `js-dl-label ${labelClass}`;
  row.appendChild(label);
  badge.appendChild(row);

  badges.push(badge);
  refreshBadge(badge);
  return badge;
}

let stashLinks: HTMLAnchorElement[] = [];

function refreshStashLinks(): void {
  stashLinks.forEach(refreshStashLink);
}

function refreshStashLink(el: HTMLAnchorElement): void {
  if (!localStashRootUrl) {
    el.classList.add("hidden");
    el.classList.remove("flex");
    return;
  }
  el.href = localStashRootUrl;
  el.classList.remove("hidden");
  el.classList.add("flex");
}

function renderStashLink(labelClass = ""): HTMLElement {
  const el = document.createElement("a");
  el.title = "Stash";
  el.className = `hidden ${BRAND_PILL_BASE}`;
  el.target = "_blank";
  el.rel = "noopener";

  const row = document.createElement("span");
  row.className = "flex items-center gap-1.5";
  row.appendChild(brandIcon(STASH_ICON_SRC, "Stash"));
  const label = document.createElement("span");
  label.className = labelClass;
  label.textContent = "Stash";
  label.style.color = STASH_COLOR;
  row.appendChild(label);
  el.appendChild(row);

  stashLinks.push(el);
  refreshStashLink(el);
  return el;
}

const TRACK_BASE = "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors duration-150";
const THUMB_BASE = "inline-block h-4 w-4 rounded-full bg-white transition-transform duration-150";

function renderToggle(label: string, isOn: () => boolean, setOn: (on: boolean) => void, onChange?: () => void): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("role", "switch");
  btn.className = "flex items-center gap-2 text-xs text-text-faint hover:text-muted transition-colors duration-150";

  const labelEl = document.createElement("span");
  labelEl.className = "whitespace-nowrap";
  labelEl.textContent = label;
  btn.appendChild(labelEl);

  const track = document.createElement("span");
  const thumb = document.createElement("span");
  track.appendChild(thumb);
  btn.appendChild(track);

  const apply = () => {
    const on = isOn();
    track.className = TRACK_BASE + " border" + (on ? " bg-accent border-accent" : " bg-white/5 border-line");
    thumb.className = THUMB_BASE + (on ? " translate-x-4" : " translate-x-0 bg-text-faint");
    btn.setAttribute("aria-checked", String(on));
  };
  btn.addEventListener("click", () => {
    setOn(!isOn());
    apply();
    onChange?.();
  });
  apply();
  return btn;
}

let authMode: "off" | "local" | "oidc" = "off";
export function setNavbarAuthMode(m: typeof authMode): void {
  authMode = m;
}

function renderLogout(): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = UTILITY_TAB_INACTIVE;
  el.textContent = "Log out";
  el.addEventListener("click", async () => {
    await api.logout();
    location.reload();
  });
  return el;
}

function renderUndoSkip(rerender: () => void): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = UTILITY_TAB_INACTIVE;
  el.title = "Undo skip: bring back the most recently skipped scene";
  el.setAttribute("aria-label", "Undo skip");
  el.appendChild(iconUndo());
  el.addEventListener("click", async () => {
    const { id } = await api.undoLastSkip();
    if (id && restoreSkipped(id)) return;
    rerender();
  });
  return el;
}

/** `textClass` lets the desktop bar drop the name on small laptops, where the tabs need the room. */
function renderBrand(textClass = ""): HTMLElement {
  const brand = document.createElement("div");
  brand.className = "flex items-center gap-2 font-bold text-text";
  brand.dataset.ss = "brand";
  brand.appendChild(customLogo("h-[22px] w-auto min-w-[22px] max-w-32 object-contain") ?? renderLogoMark());
  const brandText = document.createElement("span");
  brandText.className = textClass;
  brandText.textContent = appName();
  brand.appendChild(brandText);
  return brand;
}

function renderDesktopNav(active: Tab, onSelect: (tab: Tab) => void, onLibraryToggle: () => void): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = "hidden lg:flex items-center justify-between bg-navbar px-6 h-14";
  nav.dataset.ss = "navbar";

  const left = document.createElement("div");
  left.className = "flex items-center gap-6 h-full";
  left.appendChild(renderBrand("hidden xl:inline"));
  left.appendChild(renderTabs(LEFT_TABS, active, onSelect));
  nav.appendChild(left);

  const right = document.createElement("div");
  right.className = "flex items-center gap-3 xl:gap-4 h-full";
  right.appendChild(renderStashLink("hidden xl:inline"));
  right.appendChild(renderDownloadingBadge("hidden xl:inline"));
  right.appendChild(renderToggle("In Library", isInLibraryMode, setInLibraryMode, onLibraryToggle));
  right.appendChild(renderToggle("SFW Mode", isSfwMode, setSfwMode));
  right.appendChild(renderUndoSkip(onLibraryToggle));
  right.appendChild(renderSettingsTab(active, onSelect));
  if (authMode !== "off") right.appendChild(renderLogout());
  nav.appendChild(right);
  return nav;
}

/** Closes the previous render's mobile menu listener, since the navbar is rebuilt on every render. */
let menuListener: AbortController | undefined;

/** Phones: the brand, undo and a menu holding everything the desktop bar shows on its right. */
function renderMobileTopBar(active: Tab, onSelect: (tab: Tab) => void, onLibraryToggle: () => void): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "lg:hidden sticky top-0 z-40 flex items-center justify-between bg-navbar pl-4 pr-2 h-12";
  bar.dataset.ss = "mobile-navbar";
  bar.appendChild(renderBrand());

  const actions = document.createElement("div");
  actions.className = "flex items-center gap-1";
  actions.appendChild(renderUndoSkip(onLibraryToggle));

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = UTILITY_TAB_INACTIVE + " !px-2 !h-10";
  menuBtn.setAttribute("aria-label", "Menu");
  menuBtn.setAttribute("aria-expanded", "false");
  menuBtn.appendChild(iconMenu());
  actions.appendChild(menuBtn);
  bar.appendChild(actions);

  const menu = document.createElement("div");
  menu.className = "hidden absolute right-2 top-full mt-1 w-64 flex-col gap-1 rounded-lg border border-line bg-surface p-2 shadow-card";
  const links = document.createElement("div");
  links.className = "flex items-center gap-1";
  links.append(renderStashLink(), renderDownloadingBadge());
  menu.appendChild(links);
  for (const toggle of [
    renderToggle("In Library", isInLibraryMode, setInLibraryMode, onLibraryToggle),
    renderToggle("SFW Mode", isSfwMode, setSfwMode),
  ]) {
    toggle.classList.replace("text-xs", "text-sm");
    toggle.classList.add("justify-between", "px-3", "h-10");
    menu.appendChild(toggle);
  }
  const settings = renderSettingsTab(active, onSelect);
  settings.classList.add("!h-10");
  menu.appendChild(settings);
  if (authMode !== "off") menu.appendChild(renderLogout());
  bar.appendChild(menu);

  const setOpen = (open: boolean) => {
    menu.classList.toggle("hidden", !open);
    menu.classList.toggle("flex", open);
    menuBtn.setAttribute("aria-expanded", String(open));
  };
  menuBtn.addEventListener("click", () => setOpen(menu.classList.contains("hidden")));
  menuListener?.abort();
  menuListener = new AbortController();
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!bar.contains(e.target as Node)) setOpen(false);
    },
    { signal: menuListener.signal },
  );
  return bar;
}

/** Phones: the main tabs sit at the bottom of the screen, within reach of a thumb. */
function renderBottomTabs(active: Tab, onSelect: (tab: Tab) => void): HTMLElement {
  const bar = document.createElement("nav");
  bar.className = "lg:hidden fixed bottom-0 inset-x-0 z-40 grid grid-cols-6 border-t border-line bg-navbar pb-[env(safe-area-inset-bottom)]";
  bar.dataset.ss = "bottom-tabs";
  for (const tab of LEFT_TABS) {
    const btn = document.createElement("button");
    btn.type = "button";
    const on = tab.id === active;
    btn.className =
      "flex flex-col items-center justify-center gap-0.5 h-14 bg-transparent border-0 text-[10px] font-medium " +
      (on ? "text-accent" : "text-muted");
    btn.setAttribute("aria-current", on ? "page" : "false");
    btn.setAttribute("aria-label", tab.label);
    const label = document.createElement("span");
    label.textContent = tab.short;
    btn.append(tab.icon(), label);
    btn.addEventListener("click", () => onSelect(tab.id));
    bar.appendChild(btn);
  }
  return bar;
}

export function renderNavbar(active: Tab, onSelect: (tab: Tab) => void, onLibraryToggle: () => void): HTMLElement {
  badges = [];
  stashLinks = [];
  const header = document.createElement("header");
  header.className = "contents";
  header.append(
    renderDesktopNav(active, onSelect, onLibraryToggle),
    renderMobileTopBar(active, onSelect, onLibraryToggle),
    renderBottomTabs(active, onSelect),
  );
  void refreshDownloadingBadges();
  return header;
}
