import { api, type ExcludeSuggestion, type GlobalExcludeTag } from "../api.js";
import { iconClose, iconPlus } from "../icons.js";

/**
 * Excluded tags and the suggestions for more share one chip shape: solid once excluded, dashed while
 * only suggested, so accepting a suggestion visibly moves the same chip up into the excluded set.
 */
const CHIP = "inline-flex items-center gap-1.5 rounded-full border text-xs pl-3 pr-1.5 py-1 transition-colors";
const CHIP_EXCLUDED = `${CHIP} border-line bg-surface-2 text-text`;
const CHIP_SUGGESTED = `${CHIP} border-dashed border-line text-muted hover:border-accent hover:text-text`;
const CHIP_BUTTON = "inline-flex items-center justify-center w-5 h-5 rounded-full bg-transparent border-0 p-0 disabled:opacity-40";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function chipButton(icon: SVGSVGElement, label: string, tone: string, onClick: () => Promise<void>): HTMLButtonElement {
  const b = el("button", `${CHIP_BUTTON} ${tone}`);
  b.type = "button";
  b.title = label;
  b.setAttribute("aria-label", label);
  b.appendChild(icon);
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await onClick();
    } catch (err) {
      b.disabled = false;
      b.title = (err as Error).message;
    }
  });
  return b;
}

function sectionHead(title: string, count: HTMLElement, hint: string): HTMLElement {
  const head = el("div", "flex flex-col gap-1");
  const row = el("div", "flex items-baseline gap-2");
  row.append(el("h4", "m-0 text-sm font-semibold", title), count);
  head.append(row, el("p", "m-0 text-xs text-muted", hint));
  return head;
}

export async function renderExcludeTagsPanel(): Promise<HTMLElement> {
  const wrap = el("div", "flex flex-col gap-5 pt-2");

  // ── Excluded ────────────────────────────────────────────────────────────────
  const excluded = el("section", "flex flex-col gap-3");
  const excludedCount = el("span", "text-xs text-text-faint");
  const searchWrap = el("div", "relative w-full max-w-sm");
  const search = el("input", "w-full text-sm px-3 py-1.5");
  search.placeholder = "Search StashDB tags to exclude…";
  const results = el("div", "relative");
  searchWrap.append(search, results);
  const chips = el("div", "flex flex-wrap gap-1.5");
  excluded.append(sectionHead("Excluded tags", excludedCount, "Click × to show a tag again."), searchWrap, chips);

  // ── Suggested ───────────────────────────────────────────────────────────────
  const suggested = el("section", "flex flex-col gap-3 border-t border-line pt-5");
  const suggestedCount = el("span", "text-xs text-text-faint");
  const suggestionChips = el("div", "flex flex-wrap gap-1.5");
  suggested.append(
    sectionHead(
      "Suggested from your skips",
      suggestedCount,
      "Tags you keep skipping and hardly ever keep (skipped 8+ times, kept 30% or less), clearest first. Tags your subscribed filters search for aren't suggested. + excludes it; × stops suggesting it and brings up the next.",
    ),
    suggestionChips,
  );
  wrap.append(excluded, suggested);

  function excludedChip(t: GlobalExcludeTag): HTMLElement {
    const chip = el("span", CHIP_EXCLUDED);
    chip.append(
      el("span", "", t.name),
      chipButton(iconClose(), `Stop excluding ${t.name}`, "text-muted hover:text-text hover:bg-white/10", async () => {
        await api.removeGlobalExcludeTag(t.id);
        await renderChips();
      }),
    );
    return chip;
  }

  async function renderChips() {
    const tags = await api.listGlobalExcludeTags();
    excludedCount.textContent = String(tags.length);
    chips.replaceChildren(...(tags.length ? tags.map(excludedChip) : [el("p", "m-0 text-xs text-text-faint", "Nothing excluded yet.")]));
  }

  function suggestionChip(s: ExcludeSuggestion): HTMLElement {
    const chip = el("span", CHIP_SUGGESTED);
    chip.title = `Kept ${s.adds} of the ${s.adds + s.skips} scenes with this tag you decided on`;
    chip.append(
      el("span", "", s.name),
      el("span", "text-text-faint tabular-nums", `${s.adds}/${s.adds + s.skips}`),
      chipButton(iconPlus(), `Exclude ${s.name}`, "text-accent hover:bg-accent-dim", async () => {
        await api.acceptExcludeSuggestion(s.name);
        await Promise.all([renderChips(), renderSuggestions()]);
      }),
      chipButton(iconClose(), `Don't suggest ${s.name}`, "text-text-faint hover:text-text hover:bg-white/10", async () => {
        await api.dismissExcludeSuggestion(s.name);
        await renderSuggestions();
      }),
    );
    return chip;
  }

  async function renderSuggestions() {
    let list: ExcludeSuggestion[];
    try {
      list = await api.excludeSuggestions();
    } catch (err) {
      suggestedCount.textContent = "";
      suggestionChips.replaceChildren(el("p", "m-0 text-xs text-danger", (err as Error).message));
      return;
    }
    suggestedCount.textContent = list.length ? String(list.length) : "";
    suggestionChips.replaceChildren(...(list.length ? list.map(suggestionChip) : [el("p", "m-0 text-xs text-text-faint", "No suggestions right now.")]));
  }

  let debounce: ReturnType<typeof setTimeout>;
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    const term = search.value.trim();
    if (!term) {
      results.replaceChildren();
      return;
    }
    debounce = setTimeout(async () => {
      const matches = await api.searchTags(term);
      const list = el("div", "TagPicker-dropdown min-w-[200px]");
      for (const m of matches) {
        const item = el("div", "TagPicker-dropdown-item", m.name);
        item.addEventListener("click", async () => {
          await api.addGlobalExcludeTag(m.id, m.name);
          search.value = "";
          results.replaceChildren();
          await renderChips();
        });
        list.appendChild(item);
      }
      results.replaceChildren(list);
    }, 250);
  });

  await Promise.all([renderChips(), renderSuggestions()]);
  return wrap;
}
