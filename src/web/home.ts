import "./styles.css";
import { fetchLatest } from "./firestore-client.ts";
import {
  ORB_CODES,
  ORB_IDS,
  ORB_NAMES,
  changeHtml,
  esc,
  fmtNum,
  formatAge,
  getQueryLeague,
  iconHtml,
  initLook,
  priceInUnit,
  pricedHtml,
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import {
  CATEGORY_LABELS,
  CATEGORY_NAMES,
  VISIBLE_CATEGORIES,
  type CategoryName,
  type CompactItemLatest,
  type LatestDocPayload,
  type LeagueKey,
  type UnitKey,
} from "./types.ts";

const ANCHOR_ID_SET = new Set<string>([ORB_IDS.ex, ORB_IDS.div, ORB_IDS.chaos]);
const ORB_SLUGS: Readonly<Record<UnitKey, string>> = {
  div: "divine-orb",
  ex: "exalted-orb",
  chaos: "chaos-orb",
};

const LIST_ICONS = {
  trade: '<path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5"/>',
  up: '<path d="m3 17 6-6 4 4 8-9M15 6h6v6"/>',
  down: '<path d="m3 7 6 6 4-4 8 9M15 18h6v-6"/>',
} as const;

type FilterCat = CategoryName | "all";

const DEFAULT_ROW_LIMIT = 60;
let league: LeagueKey = getQueryLeague();
let activeCat: FilterCat = parseCatQuery();
let searchQuery = new URLSearchParams(location.search).get("q") ?? "";
let activeTab = 0;
let showAll = false;
let currentData: LatestDocPayload | null = null;
const forceLate = new URLSearchParams(location.search).has("late");
const testRateRaw = new URLSearchParams(location.search).get("testrate");
const testRate = testRateRaw && Number.isFinite(Number(testRateRaw)) ? Number(testRateRaw) : null;

function effectiveCategory(item: CompactItemLatest): CategoryName {
  if (item.id.includes("Logbook")) return "fragments";
  return CATEGORY_NAMES[item.cat] ?? "other";
}

function parseCatQuery(): FilterCat {
  const raw = new URLSearchParams(location.search).get("cat");
  if (!raw || raw === "all" || raw === "other") return "all";
  if ((VISIBLE_CATEGORIES as readonly string[]).includes(raw)) {
    return raw as CategoryName;
  }
  return "all";
}

function syncUrl(): void {
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  if (activeCat !== "all") q.set("cat", activeCat);
  if (searchQuery.trim()) q.set("q", searchQuery.trim());
  if (forceLate) q.set("late", "1");
  if (testRate !== null) q.set("testrate", String(testRate));
  const str = q.toString();
  history.replaceState(null, "", str ? `index.html?${str}` : "index.html");
}

function sparkPath(series: readonly (number | null)[], w = 400, h = 60, pad = 5): string {
  const valid = series.filter((n): n is number => n !== null && Number.isFinite(n));
  if (valid.length === 0 || series.length < 2) return "";
  const lo = Math.min(...valid);
  const hi = Math.max(...valid);
  const span = hi - lo || hi || 1;
  const xAt = (i: number) => (i * w) / (series.length - 1);
  const yAt = (n: number) => pad + ((hi - n) / span) * (h - pad * 2);
  let d = "";
  let open = false;
  for (let i = 0; i < series.length; i++) {
    const v = series[i];
    if (v === null || v === undefined || !Number.isFinite(v)) {
      open = false;
      continue;
    }
    d += `${open ? "L" : "M"}${xAt(i).toFixed(1)} ${yAt(v).toFixed(1)}`;
    open = true;
  }
  return d;
}

function rowHtml(item: CompactItemLatest, lazy = false): string {
  const u: UnitKey = unitOfItem(item);
  const isGap = item.t === "g" || priceInUnit(item, u) === null;
  const isThin = !isGap && item.t === "t";
  const price = priceInUnit(item, u);
  const cls = isGap ? "none" : isThin ? "few" : "";
  const notes: string[] = [];
  if (isGap) {
    notes.push(
      item.age !== undefined
        ? `no trade this hour, last price ${item.age} ${item.age === 1 ? "hour" : "hours"} ago`
        : "no trade this hour",
    );
  } else if (isThin) {
    notes.push("few trades");
  }
  if (item.un === 1) notes.push("unusual price");
  const title = notes.length > 0 ? `${item.n}, ${notes.join(", ")}` : item.n;
  const leaguePrefix = league !== "sc" ? `league=${league}&` : "";
  const slug = item.s || encodeURIComponent(item.id);
  const href = `item.html?${leaguePrefix}item=${encodeURIComponent(slug)}`;
  const pHtml = price === null ? `<b class="price">·</b>` : pricedHtml(price, u);
  return `<a class="row ${cls}" href="${href}" title="${esc(title)}">${iconHtml(item.id, "", lazy)}<span>${esc(item.n)}</span>${pHtml}${changeHtml(isGap ? null : item.c24)}</a>`;
}

function renderRates(data: LatestDocPayload): void {
  const el = document.getElementById("rates");
  if (!el) return;
  const cards: Array<[UnitKey, UnitKey, typeof data.anchors.divEx]> = [
    ["div", "ex", data.anchors.divEx],
    ["chaos", "ex", data.anchors.chaosEx],
    ["div", "chaos", data.anchors.divC],
  ];
  el.innerHTML = cards
    .map(([a, b, r]) => {
      const p = sparkPath(r.spk, 400, 60, 5);
      const hasGap = r.spk.some((v) => v === null || !Number.isFinite(v));
      const leaguePrefix = league !== "sc" ? `league=${league}&` : "";
      const unitParam = b === "ex" ? "" : `&unit=${b}`;
      const href = `item.html?${leaguePrefix}item=${ORB_SLUGS[a]}${unitParam}`;
      const shownVal = testRate !== null ? testRate : r.p;
      const area = p && !hasGap ? `<path d="${p}L400 60L0 60Z" fill="var(--wash)"/>` : "";
      return `<a class="card rate" href="${href}" aria-label="1 ${ORB_NAMES[a]} is ${fmtNum(shownVal)} ${ORB_NAMES[b]}">
        <span class="pair">1 ${iconHtml(ORB_IDS[a], ORB_NAMES[a])} <span class="code">${ORB_CODES[a]}</span> =</span>
        <b><span class="leaf">${fmtNum(shownVal)}</span>${iconHtml(ORB_IDS[b], ORB_NAMES[b])}<span class="code">${ORB_CODES[b]}</span></b>
        ${changeHtml(r.c24, "p")}
        <svg viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true">${area}${p ? `<path d="${p}" fill="none" stroke="var(--gold)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>` : ""}</svg>
      </a>`;
    })
    .join("");
}

function renderLists(data: LatestDocPayload): void {
  const listsEl = document.getElementById("lists");
  const tabsEl = document.getElementById("tabs");
  if (!listsEl || !tabsEl) return;

  const byId = new Map(data.items.map((it) => [it.id, it]));
  const nonAnchors = data.items.filter((it) => !ANCHOR_ID_SET.has(it.id));

  const top6 = nonAnchors
    .filter((it) => it.t === "s" && it.un !== 1)
    .sort((a, b) => b.vDiv - a.vDiv)
    .slice(0, 6);

  const rising = data.movers.up
    .map((m) => byId.get(m.id))
    .filter((it): it is CompactItemLatest => it !== undefined && !ANCHOR_ID_SET.has(it.id))
    .slice(0, 6);

  const falling = data.movers.down
    .map((m) => byId.get(m.id))
    .filter((it): it is CompactItemLatest => it !== undefined && !ANCHOR_ID_SET.has(it.id))
    .slice(0, 6);

  const groups: Array<[string, keyof typeof LIST_ICONS, CompactItemLatest[], string]> = [
    ["Most traded", "trade", top6, "Not enough active items yet."],
    ["Rising", "up", rising, "No strong risers in the last 24 hours."],
    ["Falling", "down", falling, "No strong fallers in the last 24 hours."],
  ];

  listsEl.innerHTML = groups
    .map(
      ([title, iconKey, items, emptyText], idx) =>
        `<div class="card${idx === activeTab ? " on" : ""}"><h2><svg viewBox="0 0 24 24" aria-hidden="true">${LIST_ICONS[iconKey]}</svg>${title}</h2>${items.length > 0 ? items.map((it) => rowHtml(it)).join("") : `<p class="empty">${emptyText}</p>`}</div>`,
    )
    .join("");

  tabsEl.innerHTML = groups
    .map(
      ([title], idx) =>
        `<button type="button" data-tab="${idx}" aria-pressed="${idx === activeTab}">${title}</button>`,
    )
    .join("");

  tabsEl.onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-tab]");
    if (!btn) return;
    activeTab = Number(btn.dataset["tab"] ?? 0);
    tabsEl.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b, i) => {
      b.setAttribute("aria-pressed", String(i === activeTab));
    });
    listsEl.querySelectorAll(".card").forEach((c, i) => {
      c.classList.toggle("on", i === activeTab);
    });
  };
}

function renderCategories(data: LatestDocPayload): void {
  const catsEl = document.getElementById("cats");
  if (!catsEl) return;
  const nonAnchors = data.items.filter((it) => !ANCHOR_ID_SET.has(it.id));

  const byCat = new Map<CategoryName, CompactItemLatest[]>();
  for (const it of nonAnchors) {
    const cat = effectiveCategory(it);
    const list = byCat.get(cat) ?? [];
    list.push(it);
    byCat.set(cat, list);
  }

  const available = VISIBLE_CATEGORIES.filter((name) => (byCat.get(name)?.length ?? 0) > 0);
  if (activeCat !== "all" && !available.includes(activeCat)) {
    activeCat = "all";
  }

  const buttons: string[] = [
    `<button type="button" class="cat-btn cat-all-txt" data-cat="all" aria-pressed="${activeCat === "all"}" aria-label="All items" title="All items">All</button>`,
  ];
  for (const name of available) {
    const list = [...(byCat.get(name) ?? [])].sort((a, b) => b.vDiv - a.vDiv);
    const rep = list[0];
    const label = CATEGORY_LABELS[name];
    buttons.push(
      `<button type="button" class="cat-btn" data-cat="${name}" aria-pressed="${activeCat === name}" aria-label="${esc(label)}" title="${esc(label)}">${rep ? iconHtml(rep.id, "") : esc(label.slice(0, 1))}</button>`,
    );
  }
  catsEl.innerHTML = buttons.join("");

  catsEl.onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-cat]");
    if (!btn) return;
    const next = (btn.dataset["cat"] ?? "all") as FilterCat;
    if (next === activeCat) return;
    activeCat = next;
    showAll = false;
    syncUrl();
    catsEl.querySelectorAll<HTMLButtonElement>("[data-cat]").forEach((b) => {
      b.setAttribute("aria-pressed", String(b.dataset["cat"] === activeCat));
    });
    renderGrid(data);
  };
}

function renderGrid(data: LatestDocPayload): void {
  const gridEl = document.getElementById("grid");
  const headingEl = document.getElementById("list-heading");
  if (!gridEl || !headingEl) return;

  headingEl.textContent = CATEGORY_LABELS[activeCat];
  const q = searchQuery.trim().toLowerCase();

  const trustRank = (t: CompactItemLatest["t"]) => (t === "s" ? 0 : t === "t" ? 1 : 2);
  const filtered = data.items
    .filter((it) => !ANCHOR_ID_SET.has(it.id))
    .filter((it) => {
      if (q) return it.n.toLowerCase().includes(q);
      return activeCat === "all" ? true : effectiveCategory(it) === activeCat;
    })
    .sort((a, b) => trustRank(a.t) - trustRank(b.t) || b.vDiv - a.vDiv || a.n.localeCompare(b.n));

  if (filtered.length === 0) {
    gridEl.innerHTML = q
      ? `<p class="empty">Nothing with that name.</p>`
      : `<p class="empty">No items in this group yet.</p>`;
    return;
  }

  const truncated = !showAll && filtered.length > DEFAULT_ROW_LIMIT;
  const visible = truncated ? filtered.slice(0, DEFAULT_ROW_LIMIT) : filtered;
  const btnHtml = truncated
    ? `<button type="button" class="show-all" id="show-all-btn">Show all (${filtered.length})</button>`
    : "";
  gridEl.innerHTML = visible.map((it) => rowHtml(it, true)).join("") + btnHtml;

  if (truncated) {
    document.getElementById("show-all-btn")?.addEventListener("click", () => {
      showAll = true;
      renderGrid(data);
    });
  }
}

function renderLateNote(latestHourId: number): void {
  const noteEl = document.getElementById("late-note");
  if (!noteEl) return;
  const age = formatAge(latestHourId, forceLate);
  if (age.isLate) {
    const hrs = forceLate
      ? 4
      : Math.max(3, Math.round((Date.now() / 1000 - (latestHourId + 3600)) / 3600));
    noteEl.textContent = `The newest prices are late. These are from ${hrs} hours ago.`;
  } else {
    noteEl.textContent = "";
  }
}

function showLoadingState(): void {
  const rates = document.getElementById("rates");
  const lists = document.getElementById("lists");
  const grid = document.getElementById("grid");
  if (rates) rates.innerHTML = `<div class="card state-card" style="grid-column:1/-1">Loading hourly prices…</div>`;
  if (lists) lists.innerHTML = "";
  if (grid) grid.innerHTML = "";
}

function showErrorState(msg: string): void {
  const rates = document.getElementById("rates");
  const lists = document.getElementById("lists");
  const grid = document.getElementById("grid");
  if (rates) {
    rates.innerHTML = `<div class="card state-card" style="grid-column:1/-1">Could not load prices: ${esc(msg)}<button type="button" id="retry-btn">Try again</button></div>`;
    document.getElementById("retry-btn")?.addEventListener("click", () => {
      void load(true);
    });
  }
  if (lists) lists.innerHTML = "";
  if (grid) grid.innerHTML = "";
}

async function load(bypassCache = false): Promise<void> {
  renderHeader({
    league,
    latestHourId: currentData?.hourId ?? null,
    forceLate,
    onLeague: (next) => {
      league = next;
      showAll = false;
      currentData = null;
      syncUrl();
      void load();
    },
  });
  showLoadingState();

  try {
    const data = await fetchLatest(league, bypassCache);
    currentData = data;
    renderHeader({
      league,
      latestHourId: data.hourId,
      forceLate,
      onLeague: (next) => {
        league = next;
        showAll = false;
        currentData = null;
        syncUrl();
        void load();
      },
    });
    renderLateNote(data.hourId);
    renderRates(data);
    renderLists(data);
    renderCategories(data);
    renderGrid(data);
  } catch (err) {
    showErrorState(err instanceof Error ? err.message : "Unknown error");
  }
}

initLook();
renderFooter();

const searchInput = document.getElementById("search-input") as HTMLInputElement | null;
if (searchInput) {
  searchInput.value = searchQuery;
  searchInput.addEventListener("input", () => {
    searchQuery = searchInput.value;
    showAll = false;
    syncUrl();
    if (currentData) renderGrid(currentData);
  });
}

addEventListener("keydown", (e) => {
  if (
    e.key === "/" &&
    document.activeElement?.tagName !== "INPUT" &&
    document.activeElement?.tagName !== "SELECT"
  ) {
    e.preventDefault();
    searchInput?.focus();
  }
});

void load();
