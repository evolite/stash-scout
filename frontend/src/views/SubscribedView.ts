import { api, type SavedFilter } from "../api.js";
import { isInLibraryMode } from "../components/Navbar.js";
import { iconRefresh } from "../icons.js";
import { renderChip } from "../components/Chip.js";
import { renderSceneSection } from "../components/SceneSection.js";
import { getState } from "../viewState.js";

const SECTION_PER_PAGE = 16;

type Window = "week" | "month" | "year";
const WINDOWS: { id: Window; label: string }[] = [
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
  { id: "year", label: "Year" },
];

const SUBTAB_BASE = "px-3 py-1.5 border-b-2";
const SUBTAB_ACTIVE = SUBTAB_BASE + " border-link text-link font-bold";
const SUBTAB_INACTIVE = SUBTAB_BASE + " border-transparent text-text hover:border-white";

function renderRefreshButton(onClick: () => Promise<void>): HTMLElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "flex items-center justify-center text-muted hover:text-link disabled:opacity-50";
  btn.title = "Refresh";
  const icon = iconRefresh();
  btn.appendChild(icon);
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    icon.classList.add("animate-spin");
    try {
      await onClick();
    } finally {
      icon.classList.remove("animate-spin");
      btn.disabled = false;
    }
  });
  return btn;
}

/**
 * "Best first": the server reads ahead (100–300 scenes) and orders the whole list by preference score.
 * Off by default, because that read-ahead is what makes a cold list slow.
 */
function renderRankToggle(isOn: () => boolean, set: (on: boolean) => void): HTMLElement {
  const wrap = document.createElement("span");
  wrap.hidden = true;
  const draw = () => {
    const chip = renderChip("Best first", isOn(), () => {
      set(!isOn());
      draw();
    });
    chip.title = "Order the whole list by preference score, highest first";
    chip.setAttribute("aria-pressed", String(isOn()));
    wrap.replaceChildren(chip);
  };
  draw();
  return wrap;
}

/** Wraps on desktop; on phones one row you swipe through, so a long list doesn't push the scenes down. */
const CHIP_BAR = "flex gap-1.5 mb-3 overflow-x-auto no-scrollbar -mx-3 px-3 md:mx-0 md:px-0 md:flex-wrap md:overflow-visible [&>*]:shrink-0";

export function renderSubscribedView(): HTMLElement {
  const container = document.createElement("div");
  container.className = "flex flex-col gap-3";

  const st = getState<{ window: Window; source?: string; sort: "TRENDING" | "POPULARITY" | "RANDOM"; trendingSource?: string; feedRank?: boolean; chartRank?: boolean }>(
    "subscribed",
    { window: "week", sort: "TRENDING" },
  );

  const feedWrap = document.createElement("div");
  const feedHeadingRow = document.createElement("div");
  feedHeadingRow.className = "flex items-center gap-2 mb-1.5";
  const feedHeading = document.createElement("h3");
  feedHeading.className = "text-base font-semibold";
  feedHeading.textContent = "Subscriptions";
  feedHeadingRow.appendChild(feedHeading);
  const pendingBadge = document.createElement("span");
  pendingBadge.className = "rounded bg-accent-dim text-accent text-[11px] font-bold px-2 py-0.5";
  pendingBadge.hidden = true;
  feedHeadingRow.appendChild(pendingBadge);
  feedWrap.appendChild(feedHeadingRow);

  const subTabs = document.createElement("div");
  subTabs.className = "flex gap-1 mb-2";
  for (const w of WINDOWS) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = w.id === st.window ? SUBTAB_ACTIVE : SUBTAB_INACTIVE;
    el.setAttribute("aria-current", w.id === st.window ? "page" : "false");
    el.textContent = w.label;
    el.addEventListener("click", () => {
      if (st.window === w.id) return;
      st.window = w.id;
      for (const other of Array.from(subTabs.children)) {
        other.className = other === el ? SUBTAB_ACTIVE : SUBTAB_INACTIVE;
        other.setAttribute("aria-current", other === el ? "page" : "false");
      }
      feedSection.reset();
    });
    subTabs.appendChild(el);
  }
  feedWrap.appendChild(subTabs);

  const sourceChipBar = document.createElement("div");
  sourceChipBar.className = CHIP_BAR;
  feedWrap.appendChild(sourceChipBar);

  function renderSourceChips(names: string[]) {
    sourceChipBar.innerHTML = "";
    sourceChipBar.appendChild(
      renderChip("All matches", st.source === undefined, () => {
        st.source = undefined;
        renderSourceChips(names);
        feedSection.reset();
      }),
    );
    for (const name of names) {
      sourceChipBar.appendChild(
        renderChip(name, st.source === name, () => {
          st.source = name;
          renderSourceChips(names);
          feedSection.reset();
        }),
      );
    }
  }

  const FEED_LIMIT = 100;

  const feedSection = renderSceneSection({
    perPage: SECTION_PER_PAGE,
    fetchPage: async (page, refresh) => {
      const result = await api.subscribedFeed(page, SECTION_PER_PAGE, st.window, st.source, isInLibraryMode(), refresh, !!st.feedRank);
      return { ...result, count: Math.min(result.count, FEED_LIMIT), approximateCount: false };
    },
    emptyMessage: "Nothing new right now.",
    stateKey: "feed",
    onCount: (count) => {
      pendingBadge.hidden = count === 0;
      pendingBadge.textContent = `${count} pending`;
    },
  });
  const feedRank = renderRankToggle(
    () => !!st.feedRank,
    (on) => {
      st.feedRank = on;
      feedSection.reset();
    },
  );
  feedHeadingRow.append(feedRank, renderRefreshButton(() => feedSection.refresh()));
  feedWrap.appendChild(feedSection.element);

  const divider = document.createElement("hr");
  divider.className = "border-t border-black/20";

  const trendingWrap = document.createElement("div");
  const trendingHeadingRow = document.createElement("div");
  trendingHeadingRow.className = "flex items-center gap-2 mb-1.5";
  const trendingHeading = document.createElement("h3");
  trendingHeading.className = "text-base font-semibold";
  trendingHeading.textContent = "Charts";
  trendingHeadingRow.appendChild(trendingHeading);
  trendingWrap.appendChild(trendingHeadingRow);

  const sortToggle = document.createElement("div");
  sortToggle.className = "flex gap-1 mb-2";
  for (const s of [
    { id: "TRENDING" as const, label: "Trending" },
    { id: "POPULARITY" as const, label: "Popularity" },
    { id: "RANDOM" as const, label: "Random" },
  ]) {
    const el = document.createElement("button");
    el.type = "button";
    el.className = s.id === st.sort ? SUBTAB_ACTIVE : SUBTAB_INACTIVE;
    el.textContent = s.label;
    el.addEventListener("click", () => {
      if (st.sort === s.id) return;
      st.sort = s.id;
      for (const other of Array.from(sortToggle.children)) {
        other.className = other === el ? SUBTAB_ACTIVE : SUBTAB_INACTIVE;
      }
      syncRankToggles();
      trendingSection.reset();
    });
    sortToggle.appendChild(el);
  }
  trendingWrap.appendChild(sortToggle);

  let subscribedFilters: SavedFilter[] = [];
  const trendingChipBar = document.createElement("div");
  trendingChipBar.className = CHIP_BAR;
  trendingWrap.appendChild(trendingChipBar);

  function renderTrendingChips() {
    trendingChipBar.innerHTML = "";
    trendingChipBar.appendChild(
      renderChip("All", st.trendingSource === undefined, () => {
        st.trendingSource = undefined;
        renderTrendingChips();
        trendingSection.reset();
      }),
    );
    for (const f of subscribedFilters) {
      trendingChipBar.appendChild(
        renderChip(f.name, st.trendingSource === f.name, () => {
          st.trendingSource = f.name;
          renderTrendingChips();
          trendingSection.reset();
        }),
      );
    }
    trendingChipBar.appendChild(
      renderChip("Favorites", st.trendingSource === "Favorites", () => {
        st.trendingSource = "Favorites";
        renderTrendingChips();
        trendingSection.reset();
      }),
    );
  }
  renderTrendingChips();

  const TRENDING_LIMIT = 100;

  const trendingSection = renderSceneSection({
    perPage: SECTION_PER_PAGE,
    fetchPage: async (page, refresh) => {
      const chosen = subscribedFilters.find((f) => f.name === st.trendingSource);
      const cf = chosen?.filter as Record<string, unknown> | undefined;
      const filter = {
        page,
        per_page: SECTION_PER_PAGE,
        favorites: st.trendingSource === "Favorites" ? ("PERFORMER" as const) : undefined,
        unadded: isInLibraryMode() ? undefined : ("1" as const),
        tags: cf?.tags as string | undefined,
        tags_modifier: cf?.tags_modifier as "INCLUDES" | "INCLUDES_ALL" | "EXCLUDES" | undefined,
        exclude_tags: cf?.exclude_tags as string | undefined,
        performers: cf?.performers as string | undefined,
        studios: cf?.studios as string | undefined,
      };
      const result =
        st.sort === "RANDOM"
          ? await api.randomScenes(filter, refresh)
          : await api.queryScenes({ ...filter, sort: st.sort, direction: "DESC", limit: TRENDING_LIMIT, rank: st.chartRank ? "1" : undefined }, refresh);
      return { ...result, count: Math.min(result.count, TRENDING_LIMIT), approximateCount: false };
    },
    emptyMessage: "Nothing to show right now.",
    stateKey: "trending",
  });
  const chartRank = renderRankToggle(
    () => !!st.chartRank,
    (on) => {
      st.chartRank = on;
      trendingSection.reset();
    },
  );
  trendingHeadingRow.append(chartRank, renderRefreshButton(() => trendingSection.refresh()));
  // Only offered while the scorer is on; Random has no order to improve.
  let scorerOn = false;
  const syncRankToggles = () => {
    feedRank.hidden = !scorerOn;
    chartRank.hidden = !scorerOn || st.sort === "RANDOM";
  };
  void api.preferenceScoring().then((p) => {
    scorerOn = p.enabled;
    syncRankToggles();
  }, () => {});
  trendingWrap.appendChild(trendingSection.element);

  void api.listFilters().then((filters) => {
    subscribedFilters = filters.filter((f) => f.subscribed);
    const names = subscribedFilters.map((f) => f.name);
    names.push("Favorites");
    renderSourceChips(names);
    renderTrendingChips();
  });

  container.appendChild(trendingWrap);
  container.appendChild(divider);
  container.appendChild(feedWrap);

  return container;
}
