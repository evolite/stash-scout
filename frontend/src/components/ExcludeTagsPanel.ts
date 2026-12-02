import { api, type ExcludeSuggestion } from "../api.js";
import { iconClose } from "../icons.js";

export async function renderExcludeTagsPanel(): Promise<HTMLElement> {
  const wrap = document.createElement("div");
  // Excluded tags and suggestions side by side on desktop, stacked below that.
  wrap.className = "grid gap-x-10 gap-y-2 xl:grid-cols-2 items-start";

  const chips = document.createElement("div");
  chips.className = "flex gap-2 items-center mb-2 flex-wrap";
  wrap.appendChild(chips);

  const search = document.createElement("input");
  search.placeholder = "search tag to exclude...";
  const results = document.createElement("div");
  results.className = "relative";

  async function renderChips() {
    const tags = await api.listGlobalExcludeTags();
    chips.innerHTML = "";
    for (const t of tags) {
      const chip = document.createElement("span");
      chip.className = "bg-surface-2 border border-line rounded px-3 py-1 flex items-center gap-1.5";
      chip.textContent = t.name;
      const remove = document.createElement("button");
      remove.className = "bg-transparent border-0 text-muted p-0 hover:text-text";
      remove.setAttribute("aria-label", "Remove excluded tag");
      remove.appendChild(iconClose());
      remove.addEventListener("click", async () => {
        await api.removeGlobalExcludeTag(t.id);
        await renderChips();
      });
      chip.appendChild(remove);
      chips.appendChild(chip);
    }
    const searchWrap = document.createElement("div");
    searchWrap.appendChild(search);
    searchWrap.appendChild(results);
    chips.appendChild(searchWrap);
  }

  let debounce: ReturnType<typeof setTimeout>;
  search.addEventListener("input", () => {
    clearTimeout(debounce);
    const term = search.value.trim();
    if (!term) {
      results.innerHTML = "";
      return;
    }
    debounce = setTimeout(async () => {
      const matches = await api.searchTags(term);
      results.innerHTML = "";
      const list = document.createElement("div");
      list.className = "TagPicker-dropdown min-w-[200px]";
      for (const m of matches) {
        const item = document.createElement("div");
        item.textContent = m.name;
        item.className = "TagPicker-dropdown-item";
        item.addEventListener("click", async () => {
          await api.addGlobalExcludeTag(m.id, m.name);
          search.value = "";
          results.innerHTML = "";
          await renderChips();
        });
        list.appendChild(item);
      }
      results.appendChild(list);
    }, 250);
  });

  const suggestions = document.createElement("div");
  suggestions.className = "flex flex-col gap-2 border-t border-line pt-3 xl:border-t-0 xl:pt-0 xl:border-l xl:pl-10";
  wrap.appendChild(suggestions);

  function smallButton(label: string, primary: boolean, onClick: () => Promise<void>): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.className = primary
      ? "bg-accent text-white rounded px-2.5 py-1 text-xs font-medium hover:brightness-110 disabled:opacity-40"
      : "bg-transparent border border-line text-muted rounded px-2.5 py-1 text-xs hover:text-text disabled:opacity-40";
    b.addEventListener("click", async () => {
      b.disabled = true;
      try {
        await onClick();
      } catch (err) {
        b.disabled = false;
        b.textContent = (err as Error).message;
      }
    });
    return b;
  }

  function suggestionRow(s: ExcludeSuggestion): HTMLElement {
    const row = document.createElement("div");
    row.className = "flex items-center gap-3 text-sm";
    const name = document.createElement("span");
    name.className = "font-medium min-w-[10rem]";
    name.textContent = s.name;
    const counts = document.createElement("span");
    counts.className = "text-xs text-muted flex-1";
    counts.textContent = `kept ${s.adds} of ${s.adds + s.skips}`;
    row.append(
      name,
      counts,
      smallButton("Exclude", true, async () => {
        await api.acceptExcludeSuggestion(s.name);
        await Promise.all([renderChips(), renderSuggestions()]);
      }),
      smallButton("Dismiss", false, async () => {
        await api.dismissExcludeSuggestion(s.name);
        row.remove();
      }),
    );
    return row;
  }

  async function renderSuggestions() {
    const title = document.createElement("h4");
    title.className = "m-0 text-xs font-semibold uppercase tracking-wide text-muted";
    title.textContent = "Suggested from your skips";
    const hint = document.createElement("p");
    hint.className = "m-0 text-xs text-muted";
    hint.textContent =
      "The 20 clearest tags you keep skipping and hardly ever keep (skipped 8+ times, kept 30% or less). Tags your subscribed filters search for aren't suggested. Exclude hides them everywhere; Dismiss stops suggesting one and brings up the next.";
    let list: ExcludeSuggestion[] = [];
    try {
      list = await api.excludeSuggestions();
    } catch (err) {
      suggestions.replaceChildren(title, hint, Object.assign(document.createElement("p"), { className: "m-0 text-xs text-muted", textContent: (err as Error).message }));
      return;
    }
    const empty = Object.assign(document.createElement("p"), { className: "m-0 text-xs text-text-faint", textContent: "No suggestions right now." });
    suggestions.replaceChildren(title, hint, ...(list.length ? list.map(suggestionRow) : [empty]));
  }

  await Promise.all([renderChips(), renderSuggestions()]);
  return wrap;
}
