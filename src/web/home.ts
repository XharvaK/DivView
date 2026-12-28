import "./styles.css";
import { changeIn, priceIn } from "../shared/units.ts";
import { favourites, starHtml, toggleFavourite } from "./favourites.ts";
import { fetchLatest } from "./firestore-client.ts";
import {
  ORB_CODES,
  ORB_IDS,
  ORB_NAMES,
  ORB_SLUGS,
  changeHtml,
  esc,
  fmtCompact,
  fmtNum,
  getQueryLeague,
  iconHtml,
  initLook,
  itemHref,
  pricedHtml,
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import { focusOnSlash } from "./item-search.ts";
import { keepFresh } from "./live.ts";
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

type FilterCat = CategoryName | "all";
type SortKey = "name" | "price" | "change" | "traded";

const ANCHOR_ID_SET = new Set<string>(Object.values(ORB_IDS));
const ROW_LIMIT = 60;
const COLUMNS: ReadonlyArray<{ key: SortKey; label: string; firstDir: 1 | -1 }> = [
  { key: "name", label: "Item", firstDir: 1 },
  { key: "price", label: "Price", firstDir: -1 },
  { key: "change", label: "24 h", firstDir: -1 },
  { key: "traded", label: "Traded last hour", firstDir: -1 },
];

const params = new URLSearchParams(location.search);
const forceLate = params.has("late");
const testRateRaw = params.get("testrate");
const testRate = testRateRaw && Number.isFinite(Number(testRateRaw)) ? Number(testRateRaw) : null;

let league: LeagueKey = getQueryLeague();
let activeCat: FilterCat = VISIBLE_CATEGORIES.find((c) => c === params.get("cat")) ?? "all";
let query = params.get("q") ?? "";
let sort: { key: SortKey; dir: 1 | -1 } = parseSort(params.get("sort"));
let showAll = false;
let data: LatestDocPayload | null = null;

const $ = (id: string): HTMLElement => document.getElementById(id)!;

function parseSort(raw: string | null): { key: SortKey; dir: 1 | -1 } {
  const col = COLUMNS.find((c) => c.key === raw?.replace(/^-/, ""));
  return col ? { key: col.key, dir: raw!.startsWith("-") ? -1 : 1 } : { key: "traded", dir: -1 };
}

function syncUrl(): void {
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  if (activeCat !== "all") q.set("cat", activeCat);
  if (query.trim()) q.set("q", query.trim());
  if (sort.key !== "traded" || sort.dir !== -1) q.set("sort", `${sort.dir === -1 ? "-" : ""}${sort.key}`);
  if (forceLate) q.set("late", "1");
  if (testRate !== null) q.set("testrate", String(testRate));
  const str = q.toString();
  history.replaceState(null, "", str ? `/?${str}` : "/");
}

function categoryOf(item: CompactItemLatest): CategoryName {
  if (item.id.includes("Logbook")) return "fragments";
  return CATEGORY_NAMES[item.cat] ?? "other";
}

/** The percentage that belongs to the price as shown. */
function shownChange(item: CompactItemLatest): number | null {
  return item.t === "g" ? null : changeIn(item, unitOfItem(item), data!.anchors);
}

function noteFor(item: CompactItemLatest): { cls: string; title: string } {
  const notes: string[] = [];
  let cls = "";
  if (item.t === "g") {
    cls = "none";
    notes.push(
      item.age !== undefined
        ? `no trades last hour, price is ${item.age} ${item.age === 1 ? "hour" : "hours"} old`
        : "no trades last hour",
    );
  } else if (item.t === "t") {
    cls = "few";
    notes.push("few trades");
  }
  if (item.un === 1) notes.push("unusual price");
  return { cls, title: notes.length > 0 ? `${item.n}: ${notes.join(", ")}` : "" };
}

// ------------------------------------------------------------------ big rates

function sparkPath(series: readonly (number | null)[], w: number, h: number, pad: number): string {
  const valid = series.filter((n): n is number => n !== null && Number.isFinite(n));
  if (valid.length === 0 || series.length < 2) return "";
  const lo = Math.min(...valid);
  const hi = Math.max(...valid);
  const span = hi - lo || hi || 1;
  let d = "";
  let open = false;
  series.forEach((v, i) => {
    if (v === null || !Number.isFinite(v)) {
      open = false;
      return;
    }
    d += `${open ? "L" : "M"}${((i * w) / (series.length - 1)).toFixed(1)} ${(pad + ((hi - v) / span) * (h - pad * 2)).toFixed(1)}`;
    open = true;
  });
  return d;
}

function renderRates(d: LatestDocPayload): void {
  const cards: Array<[UnitKey, UnitKey, LatestDocPayload["anchors"]["divEx"]]> = [
    ["div", "ex", d.anchors.divEx],
    ["chaos", "ex", d.anchors.chaosEx],
    ["div", "chaos", d.anchors.divC],
  ];
  $("rates").innerHTML = cards
    .map(([a, b, r]) => {
      // 25 hourly prices: exactly the 24 hours the percentage above the line talks about.
      const day = r.spk.slice(-25);
      const p = sparkPath(day, 400, 60, 5);
      const area = p && !day.some((v) => v === null) ? `<path d="${p}L400 60L0 60Z" fill="var(--wash)"/>` : "";
      const shown = testRate ?? r.p;
      return `<a class="card rate" href="${itemHref(ORB_SLUGS[a], league, b === "ex" ? {} : { unit: b })}" aria-label="1 ${ORB_NAMES[a]} is ${fmtNum(shown)} ${ORB_NAMES[b]}">
        <span class="pair-line">1 ${iconHtml(ORB_IDS[a], ORB_NAMES[a])} <span class="code">${ORB_CODES[a]}</span> =</span>
        <b><span class="leaf">${fmtNum(shown)}</span>${iconHtml(ORB_IDS[b], ORB_NAMES[b])}<span class="code">${ORB_CODES[b]}</span></b>
        ${changeHtml(r.c24, "p")}
        <svg viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true">${area}${p ? `<path d="${p}" fill="none" stroke="var(--gold)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>` : ""}</svg>
      </a>`;
    })
    .join("");
}

// ------------------------------------------------------------------ rising and falling

function renderMovers(d: LatestDocPayload): void {
  const byId = new Map(d.items.map((it) => [it.id, it]));
  const list = (ids: ReadonlyArray<{ id: string }>, sign: 1 | -1): string => {
    const rows = ids
      .map((m) => byId.get(m.id))
      .filter((it): it is CompactItemLatest => it !== undefined && !ANCHOR_ID_SET.has(it.id))
      .map((it) => ({ it, c: shownChange(it) ?? 0 }))
      .filter(({ c }) => c * sign > 0)
      .sort((x, y) => (y.c - x.c) * sign);
    return rows
      .map(({ it, c }) => {
        const u = unitOfItem(it);
        return `<a class="mover" href="${itemHref(it.s, league)}">${iconHtml(it.id)}<span>${esc(it.n)}</span>${pricedHtml(priceIn(it, u, d.anchors), u)}${changeHtml(c)}</a>`;
      })
      .join("");
  };
  const card = (title: string, rows: string, empty: string): string =>
    `<div class="card"><h2>${title} <small>in 24 h</small></h2><div class="mover-list">${rows || `<p class="empty">${empty}</p>`}</div></div>`;
  $("movers").innerHTML =
    card("Rising", list(d.movers.up, 1), "Nothing rose much in the last 24 hours.") +
    card("Falling", list(d.movers.down, -1), "Nothing fell much in the last 24 hours.");
}

// ------------------------------------------------------------------ table

function renderCategories(d: LatestDocPayload): void {
  const present = new Set(d.items.filter((it) => !ANCHOR_ID_SET.has(it.id)).map(categoryOf));
  const cats = VISIBLE_CATEGORIES.filter((c) => present.has(c));
  if (activeCat !== "all" && !cats.includes(activeCat)) activeCat = "all";
  $("cats").innerHTML = (["all", ...cats] as FilterCat[])
    .map((c) => `<button type="button" data-cat="${c}" aria-pressed="${c === activeCat}">${CATEGORY_LABELS[c]}</button>`)
    .join("");
}

function renderHead(): void {
  $("table-head").innerHTML = COLUMNS.map(({ key, label }) => {
    const on = sort.key === key;
    const aria = on ? ` aria-sort="${sort.dir === 1 ? "ascending" : "descending"}"` : "";
    return `<th scope="col" class="col-${key}"${aria}><button type="button" data-sort="${key}">${label}<i aria-hidden="true">${on ? (sort.dir === 1 ? "↑" : "↓") : ""}</i></button></th>`;
  }).join("");
}

function rowHtml(item: CompactItemLatest, isFav: boolean): string {
  const u = unitOfItem(item);
  const { cls, title } = noteFor(item);
  const traded = item.vDiv > 0 ? `${fmtCompact(item.vDiv)}${iconHtml(ORB_IDS.div, "Divine", true)}` : "·";
  return `<tr class="${cls}"${title ? ` title="${esc(title)}"` : ""}><td class="col-name"><div>${ANCHOR_ID_SET.has(item.id) ? `<span class="star"></span>` : starHtml(item.s, esc(item.n), isFav)}${iconHtml(item.id, "", true)}<a href="${itemHref(item.s, league)}">${esc(item.n)}</a></div></td><td class="col-price">${pricedHtml(priceIn(item, u, data!.anchors), u)}</td><td class="col-change">${changeHtml(shownChange(item))}</td><td class="col-traded"><span class="price">${traded}</span></td></tr>`;
}

function compare(a: CompactItemLatest, b: CompactItemLatest): number {
  const byName = a.n.localeCompare(b.n);
  if (sort.key === "name") return byName * sort.dir;
  const value = (it: CompactItemLatest): number | null =>
    sort.key === "price" ? it.pEx : sort.key === "change" ? shownChange(it) : it.vDiv;
  const x = value(a);
  const y = value(b);
  // Items without a value go last, whichever way the column is sorted.
  if (x === null || y === null) return x === y ? byName : x === null ? 1 : -1;
  // One odd trade in a thin market would lead every list of changes, so those follow the solid ones.
  if (sort.key === "change" && a.t !== b.t) return a.t === "s" ? -1 : b.t === "s" ? 1 : 0;
  return (x - y) * sort.dir || byName;
}

function renderTable(): void {
  const d = data!;
  const q = query.trim().toLowerCase();
  const rows = d.items
    // The three orbs have their own cards above, but a search still has to find them.
    .filter((it) => q !== "" || !ANCHOR_ID_SET.has(it.id))
    .filter((it) => (q ? it.n.toLowerCase().includes(q) : activeCat === "all" || categoryOf(it) === activeCat))
    .sort(compare);
  const favs = favourites();
  const pinned = rows.filter((it) => favs.has(it.s));
  const rest = rows.filter((it) => !favs.has(it.s));
  const visible = showAll ? rest : rest.slice(0, ROW_LIMIT);

  $("table-caption").textContent = q ? "Search results" : CATEGORY_LABELS[activeCat];
  renderHead();
  let html = "";
  if (pinned.length > 0) {
    html += `<tr class="group"><th colspan="4" scope="rowgroup">Favourites</th></tr>${pinned.map((it) => rowHtml(it, true)).join("")}`;
    if (visible.length > 0) html += `<tr class="group"><th colspan="4" scope="rowgroup">${q ? "Other matches" : CATEGORY_LABELS[activeCat]}</th></tr>`;
  }
  html += visible.map((it) => rowHtml(it, false)).join("");
  if (rows.length === 0) html = `<tr class="group"><td colspan="4" class="empty">Nothing with that name.</td></tr>`;
  $("table-body").innerHTML = html;

  const hidden = rest.length - visible.length;
  $("table-note").innerHTML = `${hidden > 0 ? `<button type="button" class="show-all" id="show-all">Show all ${rows.length}</button>` : ""}<span>Grey prices had few or no trades in the last hour.</span>`;
}

// ------------------------------------------------------------------ page

function header(): void {
  renderHeader({
    league,
    latestHourId: data?.hourId ?? null,
    forceLate,
    onLeague: (next) => {
      league = next;
      showAll = false;
      data = null;
      syncUrl();
      void load();
    },
  });
}

function showData(d: LatestDocPayload): void {
  data = d;
  header();
  renderRates(d);
  renderMovers(d);
  renderCategories(d);
  renderTable();
  $("all").hidden = false;
}

function showMessage(html: string): void {
  $("rates").innerHTML = `<div class="card state">${html}</div>`;
  $("movers").innerHTML = "";
  $("all").hidden = true;
}

async function load(bypassCache = false): Promise<void> {
  header();
  showMessage("<p>Loading prices…</p>");
  const asked = league;
  try {
    const d = await fetchLatest(asked, bypassCache);
    if (asked === league) showData(d);
  } catch {
    if (asked === league) {
      showMessage(`<p>The prices could not be loaded just now. <button type="button" id="retry">Try again</button></p>`);
    }
  }
}

initLook();
renderFooter();

const searchInput = $("search-input") as HTMLInputElement;
searchInput.value = query;
searchInput.addEventListener("input", () => {
  query = searchInput.value;
  showAll = false;
  syncUrl();
  if (data) renderTable();
});
focusOnSlash(searchInput);

document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  const cat = el.closest<HTMLElement>("[data-cat]")?.dataset["cat"];
  const key = el.closest<HTMLElement>("[data-sort]")?.dataset["sort"];
  const fav = el.closest<HTMLElement>("[data-fav]")?.dataset["fav"];
  if (cat) {
    activeCat = cat as FilterCat;
    query = searchInput.value = "";
    showAll = false;
    syncUrl();
    renderCategories(data!);
    renderTable();
    $("cats").querySelector<HTMLElement>(`[data-cat="${cat}"]`)?.focus();
  } else if (key) {
    const col = COLUMNS.find((c) => c.key === key)!;
    sort = sort.key === col.key ? { key: col.key, dir: sort.dir === 1 ? -1 : 1 } : { key: col.key, dir: col.firstDir };
    syncUrl();
    renderTable();
    $("table-head").querySelector<HTMLElement>(`[data-sort="${key}"]`)?.focus();
  } else if (fav) {
    toggleFavourite(fav);
    renderTable();
  } else if (el.id === "show-all") {
    showAll = true;
    renderTable();
  } else if (el.id === "retry") {
    void load(true);
  }
});

keepFresh({
  current: () => (data ? { league, data } : null),
  onTick: header,
  onNew: showData,
});

void load();
