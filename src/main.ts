import "./styles.css";
import {
  CATEGORIES,
  cleanText,
  getCarveOutId,
  getEpisodeKey,
  type Category,
  type EnrichedCarveOut,
  type EnrichedEpisode,
  type HostType,
  type MetaStore,
  type RawEpisode,
} from "./types";

type GroupMode = "items" | "episodes";
type ViewMode = "cards" | "list";
type SortMode = "newest" | "oldest" | "az";
type HostFilter = "all" | "Ben" | "David" | "Guest" | "Unattributed";

interface AppState {
  q: string;
  cat: Category | "all";
  tag: string;
  host: HostFilter;
  year: string;
  sort: SortMode;
  group: GroupMode;
  view: ViewMode;
}

const VALID_CATEGORIES = new Set<string>(CATEGORIES);
const VALID_HOSTS = new Set<HostFilter>(["all", "Ben", "David", "Guest", "Unattributed"]);
const VALID_SORTS = new Set<SortMode>(["newest", "oldest", "az"]);

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.href;
    }
  } catch {
    return null;
  }
  return null;
}

function cleanEpisodeLabel(label: string | undefined): string {
  if (!label) return "";
  return label
    .replace(/Season\s+undefined,?\s*/gi, "")
    .replace(/,?\s*Episode\s+undefined/gi, "")
    .replace(/^,\s*|\s*,$/g, "")
    .trim();
}

function parseYear(dateStr: string): number | null {
  const m = dateStr.match(/\b(19|20)\d{2}\b/);
  return m ? Number(m[0]) : null;
}

function parseTimestamp(dateStr: string): number {
  const ts = Date.parse(dateStr);
  return Number.isNaN(ts) ? 0 : ts;
}

function formatHost(host: HostType, guestName?: string): string {
  if (host === "Ben") return "Ben";
  if (host === "David") return "David";
  if (host === "Both") return "Ben & David";
  if (host === "Guest") return guestName ? `Guest: ${guestName}` : "Guest";
  return "";
}

function readStateFromUrl(): AppState {
  const params = new URLSearchParams(window.location.search);
  const rawCat = params.get("cat") || "all";
  const rawHost = (params.get("host") || "all") as HostFilter;
  const rawSort = (params.get("sort") || "newest") as SortMode;
  const rawGroup = params.get("group");
  const rawView = params.get("view");

  return {
    q: params.get("q") || "",
    cat: VALID_CATEGORIES.has(rawCat) ? (rawCat as Category) : "all",
    tag: params.get("tag") || "",
    host: VALID_HOSTS.has(rawHost) ? rawHost : "all",
    year: params.get("year") || "all",
    sort: VALID_SORTS.has(rawSort) ? rawSort : "newest",
    group: rawGroup === "episodes" ? "episodes" : "items",
    view: rawView === "list" ? "list" : "cards",
  };
}

function writeStateToUrl(state: AppState): void {
  const params = new URLSearchParams();
  if (state.q.trim()) params.set("q", state.q.trim());
  if (state.cat !== "all") params.set("cat", state.cat);
  if (state.tag) params.set("tag", state.tag);
  if (state.host !== "all") params.set("host", state.host);
  if (state.year !== "all") params.set("year", state.year);
  if (state.sort !== "newest") params.set("sort", state.sort);
  if (state.group !== "items") params.set("group", state.group);
  if (state.view !== "cards") params.set("view", state.view);

  const query = params.toString();
  const nextUrl = query ? `${window.location.pathname}?${query}` : window.location.pathname;
  window.history.replaceState(null, "", nextUrl);
}

function matchesHost(item: EnrichedCarveOut, hostFilter: HostFilter): boolean {
  if (hostFilter === "all") return true;
  if (hostFilter === "Ben") return item.host === "Ben" || item.host === "Both";
  if (hostFilter === "David") return item.host === "David" || item.host === "Both";
  return item.host === hostFilter;
}

function matchesBaseFilters(item: EnrichedCarveOut, state: AppState): boolean {
  if (!matchesHost(item, state.host)) return false;
  if (state.year !== "all" && String(item.episodeYear ?? "") !== state.year) return false;
  if (state.tag && !item.tags.some((t) => t.toLowerCase() === state.tag.toLowerCase())) {
    return false;
  }

  const query = state.q.trim().toLowerCase();
  if (!query) return true;

  const haystack = [
    item.displayName,
    item.rawName,
    item.category,
    item.tags.join(" "),
    item.host,
    item.guestName || "",
    item.episodeTitle,
    item.episodeLabel,
    item.episodeDate,
  ]
    .join(" ")
    .toLowerCase();

  return query.split(/\s+/).every((token) => haystack.includes(token));
}

function sortItems(items: EnrichedCarveOut[], sort: SortMode): EnrichedCarveOut[] {
  const copy = [...items];
  if (sort === "newest") {
    copy.sort(
      (a, b) =>
        b.episodeTimestamp - a.episodeTimestamp ||
        b.episodeIndex - a.episodeIndex ||
        a.itemIndex - b.itemIndex,
    );
  } else if (sort === "oldest") {
    copy.sort(
      (a, b) =>
        a.episodeTimestamp - b.episodeTimestamp ||
        a.episodeIndex - b.episodeIndex ||
        a.itemIndex - b.itemIndex,
    );
  } else {
    copy.sort((a, b) => a.displayName.localeCompare(b.displayName));
  }
  return copy;
}

function buildEnrichedData(
  rawEpisodes: RawEpisode[],
  metaStore: MetaStore | null,
): { items: EnrichedCarveOut[]; episodes: EnrichedEpisode[]; years: number[] } {
  const items: EnrichedCarveOut[] = [];
  const episodes: EnrichedEpisode[] = [];
  const yearSet = new Set<number>();

  rawEpisodes.forEach((ep, episodeIndex) => {
    const key = getEpisodeKey(ep);
    const timestamp = parseTimestamp(ep.date);
    const year = parseYear(ep.date);
    if (year) yearSet.add(year);

    const epItems: EnrichedCarveOut[] = ep.carveOuts.map((co, itemIndex) => {
      const id = getCarveOutId(ep, itemIndex);
      const meta = metaStore?.items?.[id];
      const host: HostType =
        meta?.host ??
        (co.carver === "Ben"
          ? "Ben"
          : co.carver === "David"
            ? "David"
            : co.carver === "Both"
              ? "Both"
              : "Unattributed");

      const enriched: EnrichedCarveOut = {
        id,
        rawName: co.name,
        displayName: meta?.displayName || cleanText(co.name),
        link: safeUrl(co.link),
        category: meta?.category || "Ideas & Culture",
        tags: meta?.tags || [],
        host,
        guestName: meta?.guestName,
        episodeTitle: cleanText(ep.title),
        episodeLabel: cleanEpisodeLabel(ep.episode),
        episodeDate: ep.date || "",
        episodeTimestamp: timestamp,
        episodeYear: year,
        episodeUrl: safeUrl(ep.url) || undefined,
        episodeIndex,
        itemIndex,
      };
      items.push(enriched);
      return enriched;
    });

    episodes.push({
      key,
      title: cleanText(ep.title),
      episode: cleanEpisodeLabel(ep.episode),
      date: ep.date || "",
      timestamp,
      year,
      url: safeUrl(ep.url) || undefined,
      episodeIndex,
      carveOuts: epItems,
    });
  });

  const years = [...yearSet].sort((a, b) => b - a);
  return { items, episodes, years };
}

function renderStats(items: EnrichedCarveOut[], episodes: EnrichedEpisode[]): void {
  const statsEl = document.getElementById("stats-strip");
  if (!statsEl) return;

  const catCounts = new Map<Category, number>();
  let benCount = 0;
  let davidCount = 0;
  for (const item of items) {
    catCounts.set(item.category, (catCounts.get(item.category) || 0) + 1);
    if (item.host === "Ben" || item.host === "Both") benCount++;
    if (item.host === "David" || item.host === "Both") davidCount++;
  }

  const topCat = [...catCounts.entries()].sort((a, b) => b[1] - a[1])[0];

  statsEl.innerHTML = `
    <div class="stat-item">
      <span class="stat-value">${items.length.toLocaleString()}</span>
      <span class="stat-label">Carve-Outs</span>
    </div>
    <div class="stat-item">
      <span class="stat-value">${episodes.length.toLocaleString()}</span>
      <span class="stat-label">Episodes</span>
    </div>
    ${
      topCat
        ? `<div class="stat-item">
      <span class="stat-value">${escapeHtml(topCat[0])} (${topCat[1]})</span>
      <span class="stat-label">Top Category</span>
    </div>`
        : ""
    }
    <div class="stat-item">
      <span class="stat-value">${benCount} / ${davidCount}</span>
      <span class="stat-label">Ben / David Picks</span>
    </div>
  `;
}

function renderCarveOutCard(item: EnrichedCarveOut): string {
  const hostLabel = formatHost(item.host, item.guestName);
  const titleHtml = item.link
    ? `<a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.displayName)}<span class="ext-arrow" aria-hidden="true">&#8599;</span></a>`
    : escapeHtml(item.displayName);

  const tagsHtml = item.tags.length
    ? `<div class="co-tags">${item.tags
        .map(
          (tag) =>
            `<button type="button" class="tag-chip" data-tag-click="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`,
        )
        .join("")}</div>`
    : "";

  const epTitleHtml = item.episodeUrl
    ? `<a class="co-episode-link" href="${escapeHtml(item.episodeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.episodeTitle)}</a>`
    : `<span class="co-episode-link">${escapeHtml(item.episodeTitle)}</span>`;

  const epMetaParts = [item.episodeLabel, item.episodeDate].filter(Boolean);

  return `
    <article class="co-card">
      <div class="co-card-top">
        <button type="button" class="cat-badge" data-cat-click="${escapeHtml(item.category)}">${escapeHtml(item.category)}</button>
        ${hostLabel ? `<span class="host-badge">${escapeHtml(hostLabel)}</span>` : ""}
      </div>
      <h3 class="co-title">${titleHtml}</h3>
      ${tagsHtml}
      <div class="co-footer">
        ${epTitleHtml}
        <span class="co-episode-meta">${escapeHtml(epMetaParts.join(" · "))}</span>
      </div>
    </article>
  `;
}

function renderCarveOutRow(item: EnrichedCarveOut): string {
  const hostLabel = formatHost(item.host, item.guestName);
  const titleHtml = item.link
    ? `<a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.displayName)}<span class="ext-arrow" aria-hidden="true">&#8599;</span></a>`
    : escapeHtml(item.displayName);

  const tagsHtml = item.tags.length
    ? `<div class="co-tags">${item.tags
        .map(
          (tag) =>
            `<button type="button" class="tag-chip" data-tag-click="${escapeHtml(tag)}">${escapeHtml(tag)}</button>`,
        )
        .join("")}</div>`
    : "";

  const epLinkHtml = item.episodeUrl
    ? `<a href="${escapeHtml(item.episodeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.episodeTitle)}</a>`
    : `<span>${escapeHtml(item.episodeTitle)}</span>`;

  return `
    <article class="co-row">
      <div class="co-row-main">
        <div class="co-row-title">${titleHtml}</div>
        ${tagsHtml}
      </div>
      <div>
        <button type="button" class="cat-badge" data-cat-click="${escapeHtml(item.category)}">${escapeHtml(item.category)}</button>
      </div>
      <div class="co-row-ep">
        ${epLinkHtml}
        <span>${escapeHtml(item.episodeDate)}</span>
      </div>
      <div class="co-row-host">${escapeHtml(hostLabel || "—")}</div>
    </article>
  `;
}

function renderEpisodeCard(ep: EnrichedEpisode, matchingItems: EnrichedCarveOut[]): string {
  const titleHtml = ep.url
    ? `<a href="${escapeHtml(ep.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ep.title)}</a>`
    : escapeHtml(ep.title);

  const metaParts = [ep.episode, ep.date].filter(Boolean);

  return `
    <article class="ep-card">
      <h4>${titleHtml}</h4>
      <ul class="ep-carveouts-list">
        ${matchingItems
          .map((item) => {
            const hostLabel = formatHost(item.host, item.guestName);
            const linkHtml = item.link
              ? `<a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.displayName)}<span class="ext-arrow" aria-hidden="true">&#8599;</span></a>`
              : escapeHtml(item.displayName);
            return `
              <li class="ep-carveout-item">
                <div class="ep-carveout-line">${linkHtml}</div>
                <div class="ep-carveout-sub">
                  <button type="button" class="cat-badge" data-cat-click="${escapeHtml(item.category)}">${escapeHtml(item.category)}</button>
                  ${hostLabel ? `<span class="host-badge">${escapeHtml(hostLabel)}</span>` : ""}
                </div>
              </li>
            `;
          })
          .join("")}
      </ul>
      <p class="ep-meta">${escapeHtml(metaParts.join(" · "))}</p>
    </article>
  `;
}

function renderEpisodeRow(ep: EnrichedEpisode, matchingItems: EnrichedCarveOut[]): string {
  const titleHtml = ep.url
    ? `<a href="${escapeHtml(ep.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(ep.title)}</a>`
    : escapeHtml(ep.title);

  const metaParts = [ep.episode, ep.date].filter(Boolean);

  return `
    <article class="ep-row">
      <div class="ep-row-header">
        <h4 class="ep-row-title">${titleHtml}</h4>
        <span class="ep-row-meta">${escapeHtml(metaParts.join(" · "))}</span>
      </div>
      <ul class="ep-carveouts-list">
        ${matchingItems
          .map((item) => {
            const hostLabel = formatHost(item.host, item.guestName);
            const linkHtml = item.link
              ? `<a href="${escapeHtml(item.link)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.displayName)}<span class="ext-arrow" aria-hidden="true">&#8599;</span></a>`
              : escapeHtml(item.displayName);
            return `
              <li class="ep-carveout-item">
                <div class="ep-carveout-line">${linkHtml}</div>
                <div class="ep-carveout-sub">
                  <button type="button" class="cat-badge" data-cat-click="${escapeHtml(item.category)}">${escapeHtml(item.category)}</button>
                  ${hostLabel ? `<span class="host-badge">${escapeHtml(hostLabel)}</span>` : ""}
                </div>
              </li>
            `;
          })
          .join("")}
      </ul>
    </article>
  `;
}

async function init(): Promise<void> {
  const resultsEl = document.getElementById("results-container");
  const countEl = document.getElementById("results-count");
  const pillsEl = document.getElementById("category-pills");
  const activeFiltersEl = document.getElementById("active-filters");
  const searchInput = document.getElementById("search-input") as HTMLInputElement | null;
  const searchClear = document.getElementById("search-clear") as HTMLButtonElement | null;
  const hostSelect = document.getElementById("host-filter") as HTMLSelectElement | null;
  const yearSelect = document.getElementById("year-filter") as HTMLSelectElement | null;
  const sortSelect = document.getElementById("sort-select") as HTMLSelectElement | null;
  const groupBtns = document.querySelectorAll<HTMLButtonElement>("[data-group-value]");
  const viewBtns = document.querySelectorAll<HTMLButtonElement>("[data-view-value]");

  if (!resultsEl || !countEl || !pillsEl || !activeFiltersEl) return;

  let rawEpisodes: RawEpisode[] = [];
  let metaStore: MetaStore | null = null;

  try {
    const [rawRes, metaRes] = await Promise.all([
      fetch("/carve-outs.json"),
      fetch("/carve-outs-meta.json").catch(() => null),
    ]);
    rawEpisodes = (await rawRes.json()) as RawEpisode[];
    if (metaRes && metaRes.ok) {
      metaStore = (await metaRes.json()) as MetaStore;
    }
  } catch (err) {
    console.error("Failed to load carve-outs data:", err);
    resultsEl.innerHTML = `<div class="empty-state"><h3>Unable to load carve-outs</h3><p>Please refresh the page to try again.</p></div>`;
    return;
  }

  const {
    items: allItems,
    episodes: allEpisodes,
    years,
  } = buildEnrichedData(rawEpisodes, metaStore);
  const episodeMap = new Map(allEpisodes.map((ep) => [ep.episodeIndex, ep]));

  renderStats(allItems, allEpisodes);

  if (yearSelect) {
    years.forEach((yr) => {
      const opt = document.createElement("option");
      opt.value = String(yr);
      opt.textContent = String(yr);
      yearSelect.appendChild(opt);
    });
  }

  const state: AppState = readStateFromUrl();

  function syncControlsFromState(): void {
    if (searchInput) searchInput.value = state.q;
    if (searchClear) searchClear.classList.toggle("visible", state.q.length > 0);
    if (hostSelect) hostSelect.value = state.host;
    if (yearSelect) yearSelect.value = state.year;
    if (sortSelect) sortSelect.value = state.sort;
    groupBtns.forEach((btn) =>
      btn.setAttribute("aria-pressed", String(btn.dataset.groupValue === state.group)),
    );
    viewBtns.forEach((btn) =>
      btn.setAttribute("aria-pressed", String(btn.dataset.viewValue === state.view)),
    );
  }

  function render(): void {
    writeStateToUrl(state);
    syncControlsFromState();

    // Items matching everything except category (for live category pill counts)
    const baseFiltered = allItems.filter((item) => matchesBaseFilters(item, state));
    const catCounts = new Map<Category, number>();
    for (const cat of CATEGORIES) catCounts.set(cat, 0);
    for (const item of baseFiltered) {
      catCounts.set(item.category, (catCounts.get(item.category) || 0) + 1);
    }

    // Category pills
    pillsEl!.innerHTML = [
      `<button type="button" class="cat-pill" data-cat-pill="all" aria-pressed="${state.cat === "all"}">All <span class="pill-count">${baseFiltered.length}</span></button>`,
      ...CATEGORIES.map((cat) => {
        const count = catCounts.get(cat) || 0;
        return `<button type="button" class="cat-pill" data-cat-pill="${escapeHtml(cat)}" aria-pressed="${state.cat === cat}">${escapeHtml(cat)} <span class="pill-count">${count}</span></button>`;
      }),
    ].join("");

    // Final filtered items
    const filtered =
      state.cat === "all"
        ? baseFiltered
        : baseFiltered.filter((item) => item.category === state.cat);

    // Active filter chips + reset
    const chips: string[] = [];
    if (state.tag) {
      chips.push(
        `<button type="button" class="active-chip" data-clear-tag>Tag: ${escapeHtml(state.tag)} &times;</button>`,
      );
    }
    const hasAnyFilter =
      state.q.trim() !== "" ||
      state.cat !== "all" ||
      state.tag !== "" ||
      state.host !== "all" ||
      state.year !== "all";
    if (hasAnyFilter) {
      chips.push(`<button type="button" class="reset-btn" data-reset-all>Reset filters</button>`);
    }
    activeFiltersEl!.innerHTML = chips.join("");

    if (filtered.length === 0) {
      countEl!.textContent = `Showing 0 of ${allItems.length} carve-outs`;
      resultsEl!.innerHTML = `
        <div class="empty-state">
          <h3>No matching carve-outs</h3>
          <p>Try broadening your search or clearing one of your active filters.</p>
          <button type="button" class="site-header-btn" data-reset-all>Reset all filters</button>
        </div>
      `;
      return;
    }

    if (state.group === "items") {
      const sorted = sortItems(filtered, state.sort);
      countEl!.textContent = `Showing ${sorted.length.toLocaleString()} of ${allItems.length.toLocaleString()} carve-outs`;

      if (state.view === "cards") {
        resultsEl!.innerHTML = `<div class="cards-grid">${sorted.map(renderCarveOutCard).join("")}</div>`;
      } else {
        resultsEl!.innerHTML = `<div class="list-stack">${sorted.map(renderCarveOutRow).join("")}</div>`;
      }
    } else {
      const grouped = new Map<number, EnrichedCarveOut[]>();
      for (const item of filtered) {
        const list = grouped.get(item.episodeIndex) || [];
        list.push(item);
        grouped.set(item.episodeIndex, list);
      }

      const matchedEpisodes = [...grouped.entries()]
        .map(([epIdx, epItems]) => ({
          ep: episodeMap.get(epIdx)!,
          items: epItems.sort((a, b) => a.itemIndex - b.itemIndex),
        }))
        .filter((entry) => Boolean(entry.ep));

      if (state.sort === "newest") {
        matchedEpisodes.sort(
          (a, b) => b.ep.timestamp - a.ep.timestamp || b.ep.episodeIndex - a.ep.episodeIndex,
        );
      } else if (state.sort === "oldest") {
        matchedEpisodes.sort(
          (a, b) => a.ep.timestamp - b.ep.timestamp || a.ep.episodeIndex - b.ep.episodeIndex,
        );
      } else {
        matchedEpisodes.sort((a, b) => a.ep.title.localeCompare(b.ep.title));
      }

      countEl!.textContent = `Showing ${filtered.length.toLocaleString()} carve-outs across ${matchedEpisodes.length.toLocaleString()} episodes`;

      if (state.view === "cards") {
        resultsEl!.innerHTML = `<div class="episodes-grid">${matchedEpisodes
          .map(({ ep, items }) => renderEpisodeCard(ep, items))
          .join("")}</div>`;
      } else {
        resultsEl!.innerHTML = `<div class="list-stack">${matchedEpisodes
          .map(({ ep, items }) => renderEpisodeRow(ep, items))
          .join("")}</div>`;
      }
    }
  }

  function resetAll(): void {
    state.q = "";
    state.cat = "all";
    state.tag = "";
    state.host = "all";
    state.year = "all";
    render();
  }

  // Event wiring
  searchInput?.addEventListener("input", () => {
    state.q = searchInput.value;
    render();
  });

  searchClear?.addEventListener("click", () => {
    state.q = "";
    searchInput?.focus();
    render();
  });

  hostSelect?.addEventListener("change", () => {
    state.host = hostSelect.value as HostFilter;
    render();
  });

  yearSelect?.addEventListener("change", () => {
    state.year = yearSelect.value;
    render();
  });

  sortSelect?.addEventListener("change", () => {
    state.sort = sortSelect.value as SortMode;
    render();
  });

  groupBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.group = btn.dataset.groupValue === "episodes" ? "episodes" : "items";
      render();
    });
  });

  viewBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      state.view = btn.dataset.viewValue === "list" ? "list" : "cards";
      render();
    });
  });

  pillsEl.addEventListener("click", (e) => {
    const target = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cat-pill]");
    if (!target) return;
    const val = target.dataset.catPill || "all";
    state.cat = VALID_CATEGORIES.has(val) ? (val as Category) : "all";
    render();
  });

  document.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const catBtn = el.closest<HTMLElement>("[data-cat-click]");
    if (catBtn?.dataset.catClick && VALID_CATEGORIES.has(catBtn.dataset.catClick)) {
      state.cat = catBtn.dataset.catClick as Category;
      render();
      return;
    }

    const tagBtn = el.closest<HTMLElement>("[data-tag-click]");
    if (tagBtn?.dataset.tagClick) {
      state.tag = state.tag === tagBtn.dataset.tagClick ? "" : tagBtn.dataset.tagClick;
      render();
      return;
    }

    if (el.closest("[data-clear-tag]")) {
      state.tag = "";
      render();
      return;
    }

    if (el.closest("[data-reset-all]")) {
      resetAll();
    }
  });

  render();
}

void init();
