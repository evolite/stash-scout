import { api, GATE_MIN_AUC, type AutoAddPreview, type PreferenceStatus } from "../api.js";

/**
 * Settings › Preference Scorer: the switches, a diagram of how scores are made, and what the model
 * learned from, listens to and gets right, drawn rather than written out.
 */

/** Categorical slots validated on the panel surface (#212529): adds and skips, and the gate's two lines. */
const COLOR = { add: "#338ced", skip: "#e76624", precision: "#00a888", recall: "#9887ef" } as const;
/** Lighter part of a stacked bar: the same hue, so the bar still reads as one series. */
const SOFT = 0.45;
const INK = { text: "#E9ECEF", muted: "#ADB5BD", faint: "#6C757D", line: "#383E44", box: "#2B2F33" } as const;

const SVG_NS = "http://www.w3.org/2000/svg";
const DEFAULT_GATE = 80;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text !== undefined) e.textContent = text;
  return e;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** A tooltip for a mark: the native one, which every pointer and screen reader gets. */
function withTitle<T extends SVGElement>(mark: T, text: string): T {
  mark.appendChild(svg("title", {}, text));
  return mark;
}

function section(title: string, hint?: string): HTMLElement {
  const s = el("section", "flex flex-col gap-2 border-t border-line pt-3");
  s.appendChild(el("h4", "m-0 text-sm font-semibold", title));
  if (hint) s.appendChild(el("p", "m-0 text-xs text-muted", hint));
  return s;
}

// ── 1. How it works ────────────────────────────────────────────────────────────

function howItWorks(): HTMLElement {
  const s = section("How it works");
  const w = 580;
  const h = 150;
  const root = svg("svg", { viewBox: `0 0 ${w} ${h}`, class: "w-full h-auto max-w-[640px]", role: "img", "aria-label": "Whisparr adds and skips, local Stash ratings and favourites, and StashDB performer looks go into the scorer, which gives each scene a score from 0 to 100 used on scene cards, by Sort by preference scores and by the auto-add gate." });
  const defs = svg("defs");
  const marker = svg("marker", { id: "pref-arrow", viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 6, markerHeight: 6, orient: "auto-start-reverse" });
  marker.appendChild(svg("path", { d: "M0,0 L10,5 L0,10 z", fill: INK.muted }));
  defs.appendChild(marker);
  root.appendChild(defs);

  const box = (x: number, y: number, bw: number, bh: number, title: string, sub: string, strong = false) => {
    root.appendChild(svg("rect", { x, y, width: bw, height: bh, rx: 6, fill: strong ? "#223047" : INK.box, stroke: strong ? "#5C8ACA" : INK.line }));
    root.appendChild(svg("text", { x: x + bw / 2, y: y + bh / 2 - 3, "text-anchor": "middle", fill: INK.text, "font-size": 14, "font-weight": 600 }, title));
    root.appendChild(svg("text", { x: x + bw / 2, y: y + bh / 2 + 13, "text-anchor": "middle", fill: INK.muted, "font-size": 11.5 }, sub));
  };
  const arrow = (x1: number, y1: number, x2: number, y2: number) =>
    root.appendChild(svg("path", { d: `M${x1},${y1} C${(x1 + x2) / 2},${y1} ${(x1 + x2) / 2},${y2} ${x2},${y2}`, fill: "none", stroke: INK.muted, "stroke-width": 1.5, "marker-end": "url(#pref-arrow)" }));

  const sources = [
    ["Whisparr", "your adds and skips"],
    ["Local Stash", "your ratings and ♥"],
    ["StashDB", "performers' looks"],
  ] as const;
  sources.forEach(([t, sub], i) => {
    const y = 6 + i * 48;
    box(0, y, 160, 40, t, sub);
    arrow(160, y + 20, 228, 75);
  });
  box(232, 50, 110, 50, "Scorer", "learns your taste", true);
  arrow(342, 75, 380, 75);
  box(384, 50, 70, 50, "0–100", "per scene");
  const uses = ["scene cards", "sorting", "auto-add gate"];
  uses.forEach((u, i) => {
    const y = 30 + i * 45;
    arrow(454, 75, 486, y);
    root.appendChild(svg("text", { x: 492, y: y + 4, fill: INK.text, "font-size": 13 }, u));
  });
  s.appendChild(root);

  const rules = el("ul", "m-0 pl-4 text-xs text-muted flex flex-col gap-0.5");
  for (const r of [
    "50 means no lean; scenes at 30 or below are dimmed. Hover a score to see why.",
    "Scenes you added and later removed count as skips. Auto-adds you kept don't count; ones you unmonitor count as skips.",
    "Tags aren't used: adds and skips share most of them.",
  ]) rules.appendChild(el("li", "", r));
  s.appendChild(rules);
  return s;
}

// ── 2. What it learned from ───────────────────────────────────────────────────

function stackedBar(label: string, color: string, parts: { name: string; n: number }[], max: number): HTMLElement {
  const row = el("div", "grid grid-cols-[3.5rem_1fr] items-center gap-2 text-xs");
  row.appendChild(el("span", "text-muted", label));
  const w = 400;
  const h = 30;
  const named = parts.map((p) => p.n + " " + p.name);
  const root = svg("svg", { viewBox: `0 0 ${w} ${h}`, class: "w-full h-auto", role: "img", "aria-label": `${label}: ${named.join(", ")}` });
  const total = parts.reduce((a, p) => a + p.n, 0);
  const scale = (w - 4) / Math.max(1, max);
  let x = 0;
  parts.forEach((p, i) => {
    if (p.n === 0) return;
    const bw = Math.max(2, p.n * scale - (i < parts.length - 1 ? 2 : 0));
    root.appendChild(withTitle(svg("rect", { x, y: 2, width: bw, height: 14, rx: 4, fill: color, "fill-opacity": i === 0 ? 1 : SOFT }), `${p.n} ${p.name}`));
    x += bw + 2;
  });
  root.appendChild(svg("text", { x: 0, y: h - 4, fill: INK.muted, "font-size": 10 }, [String(total), ...named].join(" · ")));
  row.appendChild(root);
  return row;
}

function tile(value: string, caption: string, note?: string): HTMLElement {
  const t = el("div", "bg-surface-2 rounded-md px-3 py-2 flex flex-col min-w-0");
  t.appendChild(el("span", "text-base font-semibold tabular-nums", value));
  t.appendChild(el("span", "text-[11px] text-muted leading-tight", caption));
  if (note) t.appendChild(el("span", "text-[10px] text-text-faint leading-tight", note));
  return t;
}

function learnedFrom(st: PreferenceStatus): HTMLElement {
  const s = section("What it learned from");
  const max = Math.max(st.adds, st.skips);
  s.appendChild(stackedBar("Adds", COLOR.add, [{ name: "rated", n: st.rated }, { name: "unrated", n: st.adds - st.rated }], max));
  s.appendChild(stackedBar("Skips", COLOR.skip, [{ name: "skipped", n: st.skips - st.removed }, { name: "added, then removed", n: st.removed }], max));
  const tiles = el("div", "grid grid-cols-2 sm:grid-cols-4 gap-2");
  tiles.append(
    tile(String(st.inApp), "made here", "the rest came from your library"),
    tile(String(st.opinions.performers), "performers", "rated or ♥ in Stash"),
    tile(String(st.opinions.studios), "studios", "rated or ♥ in Stash"),
    tile(String(st.looks), "performers", "with known looks"),
  );
  s.appendChild(tiles);
  return s;
}

// ── 3. What it listens to ─────────────────────────────────────────────────────

const INPUT_LABELS: Record<string, string> = {
  performers: "Performer history",
  studio: "Studio history",
  performerType: "Performer looks",
  performerRating: "Performer rating",
  studioRating: "Studio rating",
  performerFavorite: "Performer ♥",
  studioFavorite: "Studio ♥",
};

function listensTo(st: PreferenceStatus): HTMLElement | null {
  const weights = Object.entries(st.weights ?? {}).sort((a, b) => b[1] - a[1]);
  if (weights.length === 0) return null;
  const s = section("What it listens to", "How much each input moves a score, as the model weighed them. History is how often you've added or skipped that studio or performer.");
  const max = Math.max(...weights.map(([, v]) => v), 0.01);
  const list = el("div", "flex flex-col gap-1");
  for (const [k, v] of weights) {
    const row = el("div", "grid grid-cols-[8.5rem_1fr_2.5rem] items-center gap-2 text-xs");
    row.appendChild(el("span", v > 0 ? "" : "text-text-faint", INPUT_LABELS[k] ?? k));
    const root = svg("svg", { viewBox: "0 0 300 12", class: "w-full h-3", preserveAspectRatio: "none", "aria-hidden": "true" });
    root.appendChild(svg("rect", { x: 0, y: 2, width: 300, height: 8, rx: 4, fill: INK.box }));
    if (v > 0) root.appendChild(withTitle(svg("rect", { x: 0, y: 2, width: Math.max(4, (v / max) * 300), height: 8, rx: 4, fill: COLOR.add }), `${INPUT_LABELS[k] ?? k}: ${v.toFixed(2)}`));
    row.appendChild(root);
    row.appendChild(el("span", `tabular-nums text-right ${v > 0 ? "text-muted" : "text-text-faint"}`, v > 0 ? v.toFixed(2) : "unused"));
    list.appendChild(row);
  }
  s.appendChild(list);
  return s;
}

// ── 4. How well it does ───────────────────────────────────────────────────────

const auc = (v: number | undefined) => (v === undefined ? "—" : v.toFixed(2));

function histogram(h: { adds: number[]; skips: number[] }): HTMLElement {
  const wrap = el("div", "flex flex-col gap-1");
  const total = { adds: h.adds.reduce((a, b) => a + b, 0) || 1, skips: h.skips.reduce((a, b) => a + b, 0) || 1 };
  const share = { adds: h.adds.map((n) => n / total.adds), skips: h.skips.map((n) => n / total.skips) };
  const max = Math.max(...share.adds, ...share.skips, 0.01);
  const w = 600;
  const plotH = 110;
  const left = 30;
  const band = (w - left) / h.adds.length;
  const barW = (band - 8) / 2;
  const top = 8;
  const root = svg("svg", { viewBox: `0 0 ${w} ${plotH + top + 22}`, class: "w-full h-auto", role: "img", "aria-label": "Held-out scores of adds and skips by score band" });
  const plot = svg("g", { transform: `translate(0 ${top})` });
  root.appendChild(plot);
  for (const f of [0, 0.5, 1]) {
    const y = plotH - f * plotH;
    plot.appendChild(svg("line", { x1: left, x2: w, y1: y, y2: y, stroke: INK.line, "stroke-width": 1 }));
    plot.appendChild(svg("text", { x: left - 4, y: y + 3, "text-anchor": "end", fill: INK.faint, "font-size": 9 }, `${Math.round(f * max * 100)}%`));
  }
  h.adds.forEach((_, i) => {
    const x0 = left + i * band + 3;
    (["adds", "skips"] as const).forEach((k, j) => {
      const v = share[k][i];
      const bh = (v / max) * plotH;
      const n = h[k][i];
      if (n > 0) {
        plot.appendChild(
          withTitle(
            svg("rect", { x: x0 + j * (barW + 2), y: plotH - bh, width: barW, height: Math.max(bh, 1), rx: Math.min(4, barW / 2), fill: k === "adds" ? COLOR.add : COLOR.skip }),
            `Scores ${i * 10}–${i * 10 + 9}: ${n} ${k} (${Math.round(v * 100)}% of ${k})`,
          ),
        );
      }
    });
    plot.appendChild(svg("text", { x: x0 + band / 2 - 3, y: plotH + 14, "text-anchor": "middle", fill: INK.faint, "font-size": 9 }, `${i * 10}`));
  });
  wrap.appendChild(root);
  wrap.appendChild(legend([["Adds", COLOR.add], ["Skips", COLOR.skip]], "share of each, by score (decisions it was tested on, not trained on)"));
  return wrap;
}

function legend(items: [string, string][], note?: string): HTMLElement {
  const row = el("div", "flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted");
  for (const [name, color] of items) {
    const item = el("span", "inline-flex items-center gap-1");
    const swatch = el("span", "inline-block w-2.5 h-2.5 rounded-sm");
    swatch.style.background = color;
    item.append(swatch, name);
    row.appendChild(item);
  }
  if (note) row.appendChild(el("span", "text-text-faint", note));
  return row;
}

function howWell(st: PreferenceStatus): HTMLElement {
  const s = section("How well it does", "Accuracy is AUC: how often an add scores above a skip. 0.5 is guessing, 1 is perfect.");
  const tiles = el("div", "grid grid-cols-2 sm:grid-cols-4 gap-2");
  tiles.append(
    tile(auc(st.auc), "overall", "tested on decisions it didn't learn from"),
    tile(auc(st.recentAuc), st.recentInApp ? "newest decisions made here" : "newest decisions", st.recentAuc === undefined ? "not enough dated decisions yet" : "learned only from older ones"),
    tile(auc(st.liveAuc), "scores you saw", st.liveAuc === undefined ? `needs 10 adds and 10 skips made here (has ${st.liveDecisions})` : `on your last ${st.liveDecisions} decisions`),
    tile(auc(st.ratingCorrelation), "follows your ratings", st.ratingCorrelation === undefined ? "needs 20 rated adds" : "rank correlation, 1 = perfectly"),
  );
  s.appendChild(tiles);
  if (st.histogram) s.appendChild(histogram(st.histogram));
  return s;
}

// ── 5. Auto-add gate ──────────────────────────────────────────────────────────

function gateStateText(st: PreferenceStatus): string {
  if (st.autoAddMinScore == null) return "Off: auto-add adds every match.";
  if (!st.enabled || st.state !== "ready") return `Inactive (scorer is ${st.enabled ? st.state : "off"}): auto-add adds every match.`;
  if ((st.auc ?? 0) < GATE_MIN_AUC) return `Inactive (accuracy ${st.auc?.toFixed(2)} is below ${GATE_MIN_AUC}): auto-add adds every match.`;
  return `Active: auto-add only takes scenes scoring ${st.autoAddMinScore} or more.`;
}

function gateEstimate(st: PreferenceStatus, t: number): string {
  const row = st.thresholds?.find((r) => r.t === t);
  if (!row) return "";
  return `At ${t}: about ${Math.round(row.precision * 10)} in 10 auto-adds would be scenes you'd add yourself, and ${Math.round(row.recall * 100)}% of the scenes you'd add get through.`;
}

/** Precision and recall against the threshold, with a marker at the chosen one. */
function gateChart(rows: NonNullable<PreferenceStatus["thresholds"]>, t: number): SVGSVGElement {
  const w = 600;
  const plotH = 110;
  const left = 34;
  const right = 70;
  const xs = rows.map((r) => r.t);
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  const x = (v: number) => left + ((v - lo) / Math.max(1, hi - lo)) * (w - left - right);
  const y = (v: number) => plotH - v * plotH + 4;
  const root = svg("svg", { viewBox: `0 0 ${w} ${plotH + 24}`, class: "w-full h-auto", role: "img", "aria-label": "Precision and recall of the auto-add gate at each threshold" });
  for (const f of [0, 0.5, 1]) {
    root.appendChild(svg("line", { x1: left, x2: w - right, y1: y(f), y2: y(f), stroke: INK.line }));
    root.appendChild(svg("text", { x: left - 4, y: y(f) + 3, "text-anchor": "end", fill: INK.faint, "font-size": 9 }, `${f * 100}%`));
  }
  for (const r of rows) root.appendChild(svg("text", { x: x(r.t), y: plotH + 20, "text-anchor": "middle", fill: INK.faint, "font-size": 9 }, String(r.t)));
  const lines = [
    ["precision", "you'd add it", COLOR.precision],
    ["recall", "of your adds", COLOR.recall],
  ] as const;
  for (const [k, label, color] of lines) {
    root.appendChild(svg("polyline", { points: rows.map((r) => `${x(r.t)},${y(r[k])}`).join(" "), fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round" }));
    for (const r of rows) {
      root.appendChild(svg("circle", { cx: x(r.t), cy: y(r[k]), r: 3, fill: color, stroke: "#212529", "stroke-width": 2 }));
      root.appendChild(withTitle(svg("circle", { cx: x(r.t), cy: y(r[k]), r: 9, fill: "transparent" }), `At ${r.t}: ${Math.round(r[k] * 100)}% ${label}`));
    }
    const last = rows.at(-1)!;
    root.appendChild(svg("text", { x: x(last.t) + 8, y: y(last[k]) + 3, fill: INK.muted, "font-size": 10 }, label));
  }
  if (rows.some((r) => r.t === t)) {
    root.appendChild(svg("line", { x1: x(t), x2: x(t), y1: y(1) - 2, y2: y(0), stroke: INK.text, "stroke-width": 1, "stroke-dasharray": "3 3" }));
  }
  return root;
}

function renderPreviewList(label: string, items: AutoAddPreview["wouldAdd"]): HTMLElement {
  const block = el("div");
  block.appendChild(el("p", "m-0 text-xs font-semibold", `${label} (${items.length})`));
  const ul = el("ul", "m-0 mt-1 pl-4 text-xs text-muted flex flex-col gap-0.5");
  for (const it of items.slice(0, 10)) {
    const li = el("li");
    const a = el("a", "sfw-text hover:text-link", it.title ?? it.id);
    a.href = `https://stashdb.org/scenes/${it.id}`;
    a.target = "_blank";
    a.rel = "noopener";
    li.append(a, ` · ${it.score ?? "no score"}`);
    ul.appendChild(li);
  }
  block.appendChild(ul);
  return block;
}

function renderAutoAddGate(): { el: HTMLElement; show: (st: PreferenceStatus) => void } {
  const s = section("Auto-add gate", "Lets auto-add take only scenes that score high enough. Higher is stricter: fewer scenes you wouldn't want, but more held back for you to decide.");
  const row = el("label", "flex items-center gap-2 text-sm flex-wrap");
  const checkbox = el("input");
  checkbox.type = "checkbox";
  const label = el("span");
  const slider = el("input", "w-40");
  slider.type = "range";
  slider.min = "50";
  slider.max = "95";
  slider.step = "5";
  row.append(checkbox, label, slider);
  const chart = el("div", "flex flex-col gap-1");
  const estimate = el("p", "m-0 text-xs text-muted");
  const state = el("p", "m-0 text-xs text-muted");
  const previewBtn = el("button", "bg-black/20 text-text hover:bg-white/10 rounded px-2.5 py-1.5 text-xs self-start transition disabled:opacity-40", "Preview next run");
  previewBtn.type = "button";
  const preview = el("div", "flex flex-col gap-2");
  s.append(row, chart, estimate, state, previewBtn, preview);

  let current: PreferenceStatus | null = null;
  const render = () => {
    if (!current) return;
    const t = Number(slider.value);
    label.textContent = `Only auto-add scenes scoring at least ${t}`;
    slider.disabled = !checkbox.checked;
    estimate.textContent = gateEstimate(current, t);
    state.textContent = gateStateText(current);
    chart.replaceChildren();
    if (current.thresholds?.length) {
      chart.append(gateChart(current.thresholds, t), legend([["you'd add it (precision)", COLOR.precision], ["of your adds let through (recall)", COLOR.recall]], "dashed line: your threshold"));
    }
  };
  const save = async () => {
    checkbox.disabled = slider.disabled = true;
    try {
      current = await api.setAutoAddThreshold(checkbox.checked ? Number(slider.value) : null);
    } catch (err) {
      state.textContent = (err as Error).message;
    } finally {
      checkbox.disabled = false;
      render();
    }
  };
  checkbox.addEventListener("change", () => void save());
  slider.addEventListener("input", render);
  slider.addEventListener("change", () => void save());
  previewBtn.addEventListener("click", async () => {
    previewBtn.disabled = true;
    preview.replaceChildren();
    try {
      const p = await api.autoAddPreview();
      preview.append(
        el("p", "m-0 text-xs text-muted", p.gate === "active" ? `Gate active at ${p.minScore}.` : `Gate inactive (${p.reason}): every match would be added.`),
        renderPreviewList("Would add", p.wouldAdd),
      );
      if (p.gate === "active") preview.append(renderPreviewList("Held for you", p.held));
    } catch (err) {
      preview.textContent = (err as Error).message;
    } finally {
      previewBtn.disabled = false;
    }
  });

  return {
    el: s,
    show: (st) => {
      current = st;
      checkbox.checked = st.autoAddMinScore != null;
      slider.value = String(st.autoAddMinScore ?? DEFAULT_GATE);
      render();
    },
  };
}

// ── The panel ─────────────────────────────────────────────────────────────────

function stateText(st: PreferenceStatus): string | null {
  switch (st.state) {
    case "off":
      return "Off.";
    case "training":
      return `Learning from ${st.adds} adds and ${st.skips} skips…`;
    case "not-enough-data":
      return `Needs at least 20 adds and 20 skips (has ${st.adds} and ${st.skips}).`;
    case "unavailable":
      return `Unavailable: ${st.error ?? "Whisparr or local Stash is not reachable"}.`;
    case "ready":
      return null;
  }
}

function toggle(text: string, hint: string): { row: HTMLElement; box: HTMLInputElement } {
  const wrap = el("div", "flex flex-col gap-0.5");
  const row = el("label", "flex items-center gap-2 text-sm");
  const box = el("input");
  box.type = "checkbox";
  box.disabled = true;
  row.append(box, el("span", "", text));
  wrap.append(row, el("p", "m-0 pl-6 text-xs text-muted", hint));
  return { row: wrap, box };
}

export function renderPreferencePanel(initial: Promise<PreferenceStatus>): HTMLElement {
  const panel = el("div", "p-4 sm:p-5 flex flex-col gap-3");
  panel.appendChild(el("h3", "m-0 text-sm font-semibold", "Preference Scorer"));
  panel.appendChild(el("p", "m-0 text-xs text-muted", "Scores every scene 0–100 on how likely you are to add it rather than skip it. Needs Whisparr and local Stash."));
  const show = toggle("Show preference scores", "A score chip on every scene card.");
  const status = el("p", "m-0 text-xs text-muted", "Loading…");
  // One column on narrow screens; on desktop what it learned sits beside how well it does and the gate.
  const learned = el("div", "flex flex-col gap-3");
  const well = el("div", "flex flex-col gap-3");
  const gate = renderAutoAddGate();
  const left = el("div", "flex flex-col gap-3 min-w-0");
  left.append(howItWorks(), learned);
  const right = el("div", "flex flex-col gap-3 min-w-0");
  right.append(well, gate.el);
  const columns = el("div", "grid gap-x-10 gap-y-3 xl:grid-cols-2 items-start");
  columns.append(left, right);
  panel.append(show.row, status, columns);

  let poll: ReturnType<typeof setTimeout> | undefined;
  const render = (st: PreferenceStatus) => {
    show.box.checked = st.enabled;
    show.box.disabled = false;
    const text = stateText(st);
    status.textContent = text ?? "";
    status.hidden = text === null;
    learned.replaceChildren();
    well.replaceChildren();
    if (st.state === "ready") {
      learned.append(learnedFrom(st));
      const weights = listensTo(st);
      if (weights) learned.append(weights);
      well.append(howWell(st));
    }
    gate.show(st);
    clearTimeout(poll);
    if (st.state === "training" && panel.isConnected) poll = setTimeout(() => void api.preferenceScoring().then(render), 2000);
  };
  const onToggle = (box: HTMLInputElement, call: (on: boolean) => Promise<PreferenceStatus>, busy: string) =>
    box.addEventListener("change", async () => {
      box.disabled = true;
      status.hidden = false;
      status.textContent = busy;
      try {
        render(await call(box.checked));
      } catch (err) {
        box.checked = !box.checked;
        box.disabled = false;
        status.textContent = (err as Error).message;
      }
    });
  onToggle(show.box, (on) => api.setPreferenceScoring(on), "Updating…");
  void initial.then(render, (err: Error) => (status.textContent = err.message));
  return panel;
}
