import "./styles.css";
import { homePath, pairPath } from "../shared/routes.ts";
import { PAIR_DIV_CHAOS_ID } from "../shared/types.ts";
import { marketView, priceIn, sortPriceInEx } from "../shared/units.ts";
import { categoriesIn, categoryOf } from "./categories.ts";
import { favourites, starHtml, watchStars } from "./favourites.ts";
import { fetchHistoryMonth, fetchLatest } from "./firestore-client.ts";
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
  itemDocSlug,
  itemHref,
  pricedHtml,
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import { mountSearch, typeToSearch } from "./item-search.ts";
import { keepFresh } from "./live.ts";
import { monthsBack } from "./series.ts";
import {
  CATEGORY_LABELS,
  LEAGUE_CONFIG,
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
  { key: "change", label: "24H", firstDir: -1 },
  { key: "traded", label: "Traded last hour", firstDir: -1 },
];

const params = new URLSearchParams(location.search);
const forceLate = params.has("late");
const testRateRaw = params.get("testrate");
const testRate = testRateRaw && Number.isFinite(Number(testRateRaw)) ? Number(testRateRaw) : null;

let league: LeagueKey = getQueryLeague();
let activeCat: FilterCat = VISIBLE_CATEGORIES.find((c) => c === params.get("cat")) ?? "all";
let sort: { key: SortKey; dir: 1 | -1 } = parseSort(params.get("sort"));
let showAll = false;
let data: LatestDocPayload | null = null;
let failed = false;
let rateSwapTimer: number | null = null;

function stopRateSwap(): void {
  if (rateSwapTimer !== null) {
    clearInterval(rateSwapTimer);
    rateSwapTimer = null;
  }
}

const $ = (id: string): HTMLElement => document.getElementById(id)!;

function parseSort(raw: string | null): { key: SortKey; dir: 1 | -1 } {
  const col = COLUMNS.find((c) => c.key === raw?.replace(/^-/, ""));
  return col ? { key: col.key, dir: raw!.startsWith("-") ? -1 : 1 } : { key: "traded", dir: -1 };
}

function syncUrl(): void {
  const q = new URLSearchParams();
  if (activeCat !== "all") q.set("cat", activeCat);
  if (sort.key !== "traded" || sort.dir !== -1) q.set("sort", `${sort.dir === -1 ? "-" : ""}${sort.key}`);
  if (forceLate) q.set("late", "1");
  if (testRate !== null) q.set("testrate", String(testRate));
  const str = q.toString();
  const base = homePath(league);
  history.replaceState(null, "", str ? `${base}?${str}` : base);
}

/** The percentage that belongs to the price as shown. */
function shownChange(item: CompactItemLatest): number | null {
  const view = marketView(item, unitOfItem(item), data!.anchors);
  return view.trust === "g" ? null : view.c24;
}

function noteFor(item: CompactItemLatest): { cls: string; title: string } {
  const view = marketView(item, unitOfItem(item), data!.anchors);
  const notes: string[] = [];
  let cls = "";
  if (view.trust === "g") {
    cls = "none";
    notes.push(
      view.age !== undefined
        ? `no trades last hour, price is ${view.age} ${view.age === 1 ? "hour" : "hours"} old`
        : "no trades last hour",
    );
  } else if (view.trust === "t") {
    cls = "few";
    notes.push("few trades");
  }
  if (view.unusual) notes.push("unusual price");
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

function sparkSvg(series: readonly (number | null)[], cls: string): string {
  const p = sparkPath(series, 400, 60, 5);
  const area = p && !series.some((v) => v === null) ? `<path d="${p}L400 60L0 60Z" fill="var(--wash)"/>` : "";
  return `<svg class="${cls}" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true">${area}${p ? `<path d="${p}" fill="none" stroke="var(--gold)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>` : ""}</svg>`;
}

function renderRates(d: LatestDocPayload): void {
  stopRateSwap();
  const cards: Array<[UnitKey, UnitKey, LatestDocPayload["anchors"]["divEx"], string]> = [
    ["div", "ex", d.anchors.divEx, ORB_IDS.div],
    ["chaos", "ex", d.anchors.chaosEx, ORB_IDS.chaos],
    ["div", "chaos", d.anchors.divC, PAIR_DIV_CHAOS_ID],
  ];
  const ratesEl = $("rates");
  ratesEl.dataset["span"] = "24h";
  ratesEl.innerHTML = cards
    .map(([a, b, r, histId]) => {
      // 25 hourly prices: exactly the 24 hours the percentage above the line talks about.
      const day = r.spk.slice(-25);
      const shown = testRate ?? r.p;
      return `<a class="card rate" data-hist="${histId}" href="${pairPath({ itemSlug: ORB_SLUGS[a], unit: b, flip: false, league })}" aria-label="1 ${ORB_NAMES[a]} is ${fmtNum(shown)} ${ORB_NAMES[b]}">
        <span class="pair-line">1 ${iconHtml(ORB_IDS[a], ORB_NAMES[a])} <span class="code">${ORB_CODES[a]}</span> =</span>
        <b><span class="leaf">${fmtNum(shown)}</span>${iconHtml(ORB_IDS[b], ORB_NAMES[b])}<span class="code">${ORB_CODES[b]}</span></b>
        <div class="rate-change">
          <p class="slot-24h">${changeHtml(r.c24)} <span class="lbl-full">in 24H</span><span class="lbl-short">24H</span></p>
          <p class="slot-7d" aria-hidden="true"></p>
        </div>
        <div class="rate-spark">
          ${sparkSvg(day, "spk-24h")}
          <svg class="spk-7d" viewBox="0 0 400 60" preserveAspectRatio="none" aria-hidden="true"></svg>
        </div>
      </a>`;
    })
    .join("");
  void loadWeeklyRates(d, league);
}

async function loadWeeklyRates(d: LatestDocPayload, asked: LeagueKey): Promise<void> {
  const months = monthsBack(d.hourId, 168, LEAGUE_CONFIG[asked].firstMonth);
  const defs: Array<[string, LatestDocPayload["anchors"]["divEx"]]> = [
    [ORB_IDS.div, d.anchors.divEx],
    [ORB_IDS.chaos, d.anchors.chaosEx],
    [PAIR_DIV_CHAOS_ID, d.anchors.divC],
  ];
  let loaded: Array<Map<number, number | null>>;
  try {
    loaded = await Promise.all(
      defs.map(async ([id]) => {
        const docs = await Promise.all(
          months.map((m) => fetchHistoryMonth(asked, itemDocSlug(id), m, d.hourId)),
        );
        const map = new Map<number, number | null>();
        for (const doc of docs) {
          for (const [h, tuple] of Object.entries(doc?.hours ?? {})) {
            map.set(Number(h), tuple[0] ?? null);
          }
        }
        return map;
      }),
    );
  } catch {
    return;
  }
  if (data !== d || league !== asked) return;

  const ratesEl = $("rates");
  let hasAnyWeekly = false;
  defs.forEach(([id, r], idx) => {
    const map = loaded[idx]!;
    const startH = d.hourId - 168 * 3600;
    const series: Array<number | null> = [];
    for (let h = startH; h <= d.hourId; h += 3600) {
      series.push(map.get(h) ?? null);
    }
    // Overlay the last 48 hourly quotes from `latest` so current-day hours require zero `today` reads.
    r.spk.forEach((v, i) => {
      const h = d.hourId - (r.spk.length - 1 - i) * 3600;
      const pos = Math.round((h - startH) / 3600);
      if (pos >= 0 && pos < series.length) series[pos] = v;
    });
    const now = series[series.length - 1] ?? null;
    const week = series[0] ?? null;
    const c7 = now !== null && week !== null && week > 0 ? (now / week - 1) * 100 : null;
    const path = sparkPath(series, 400, 60, 5);
    if (c7 !== null || path) hasAnyWeekly = true;

    const card = ratesEl.querySelector<HTMLElement>(`[data-hist="${id}"]`);
    if (!card) return;
    const slot7 = card.querySelector<HTMLElement>(".slot-7d");
    if (slot7) slot7.innerHTML = `${changeHtml(c7)} <span class="lbl-full">in 7D</span><span class="lbl-short">7D</span>`;
    const spk7 = card.querySelector<SVGElement>(".spk-7d");
    if (spk7 && path) {
      const area = !series.some((v) => v === null) ? `<path d="${path}L400 60L0 60Z" fill="var(--wash)"/>` : "";
      spk7.innerHTML = `${area}<path d="${path}" fill="none" stroke="var(--gold)" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
    }
  });

  if (!hasAnyWeekly) return;
  stopRateSwap();
  rateSwapTimer = window.setInterval(() => {
    const next = ratesEl.dataset["span"] === "7d" ? "24h" : "7d";
    ratesEl.dataset["span"] = next;
    for (const s24 of ratesEl.querySelectorAll(".slot-24h")) s24.setAttribute("aria-hidden", String(next !== "24h"));
    for (const s7 of ratesEl.querySelectorAll(".slot-7d")) s7.setAttribute("aria-hidden", String(next !== "7d"));
  }, 7000);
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
    `<div class="card"><h2>${title} <small>in 24H</small></h2><div class="mover-list">${rows || `<p class="empty">${empty}</p>`}</div></div>`;
  $("movers").innerHTML =
    card("Rising", list(d.movers.up, 1), "Nothing rose much in the last 24 hours.") +
    card("Falling", list(d.movers.down, -1), "Nothing fell much in the last 24 hours.");
}

// ------------------------------------------------------------------ table

function renderCategories(d: LatestDocPayload): void {
  const cats = categoriesIn(d.items.filter((it) => !ANCHOR_ID_SET.has(it.id)));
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
  const view = marketView(item, u, data!.anchors);
  const { cls, title } = noteFor(item);
  const traded = view.volDiv > 0 ? `${fmtCompact(view.volDiv)}${iconHtml(ORB_IDS.div, "Divine", true)}` : "·";
  return `<tr class="${cls}"${title ? ` title="${esc(title)}"` : ""}><td class="col-name"><div>${starHtml(item.s, esc(item.n), isFav)}${iconHtml(item.id, "", true)}<a href="${itemHref(item.s, league)}">${esc(item.n)}</a></div></td><td class="col-price">${pricedHtml(view.price, u)}</td><td class="col-change">${changeHtml(view.trust === "g" ? null : view.c24)}</td><td class="col-traded"><span class="price">${traded}</span></td></tr>`;
}

function compare(a: CompactItemLatest, b: CompactItemLatest): number {
  const byName = a.n.localeCompare(b.n);
  if (sort.key === "name") return byName * sort.dir;
  const va = marketView(a, unitOfItem(a), data!.anchors);
  const vb = marketView(b, unitOfItem(b), data!.anchors);
  const value = (it: CompactItemLatest, v: typeof va): number | null =>
    sort.key === "price" ? sortPriceInEx(it, data!.anchors) : sort.key === "change" ? (v.trust === "g" ? null : v.c24) : v.volDiv;
  const x = value(a, va);
  const y = value(b, vb);
  // Items without a value go last, whichever way the column is sorted.
  if (x === null || y === null) return x === y ? byName : x === null ? 1 : -1;
  // One odd trade in a thin market would lead every list of changes, so those follow the solid ones.
  if (sort.key === "change" && va.trust !== vb.trust) return va.trust === "s" ? -1 : vb.trust === "s" ? 1 : 0;
  return (x - y) * sort.dir || byName;
}

function renderTable(): void {
  const d = data!;
  const favs = favourites();
  const rows = d.items
    // The three orbs have their own cards above, so the table shows them only when starred.
    .filter((it) => !ANCHOR_ID_SET.has(it.id) || favs.has(it.s))
    .filter((it) => activeCat === "all" || categoryOf(it) === activeCat)
    .sort(compare);
  const pinned = rows.filter((it) => favs.has(it.s));
  const rest = rows.filter((it) => !favs.has(it.s));
  const visible = showAll ? rest : rest.slice(0, ROW_LIMIT);

  $("table-caption").textContent = CATEGORY_LABELS[activeCat];
  renderHead();
  let html = "";
  if (pinned.length > 0) {
    html += `<tr class="group"><th colspan="4" scope="rowgroup">Favourites</th></tr>${pinned.map((it) => rowHtml(it, true)).join("")}`;
    if (visible.length > 0) html += `<tr class="group"><th colspan="4" scope="rowgroup">${CATEGORY_LABELS[activeCat]}</th></tr>`;
  }
  html += visible.map((it) => rowHtml(it, false)).join("");
  if (rows.length === 0) html = `<tr class="group"><td colspan="4" class="empty">Nothing here yet.</td></tr>`;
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
  document.getElementById("page-text")?.remove();
  data = d;
  header();
  search.refresh();
  renderRates(d);
  renderMovers(d);
  renderCategories(d);
  renderTable();
  $("all").hidden = false;
}

function showMessage(html: string): void {
  stopRateSwap();
  $("rates").innerHTML = `<div class="card state">${html}</div>`;
  $("movers").innerHTML = "";
  $("all").hidden = true;
}

async function load(bypassCache = false): Promise<void> {
  failed = false;
  header();
  showMessage("<p>Loading prices…</p>");
  const asked = league;
  try {
    const d = await fetchLatest(asked, bypassCache);
    if (asked === league) showData(d);
  } catch {
    if (asked === league) {
      failed = true;
      showMessage(`<p>The prices could not be loaded just now. <button type="button" id="retry">Try again</button></p>`);
    }
  }
}

initLook();
renderFooter();
if (params.has("league")) syncUrl();

header();
const search = mountSearch($("header-search"), { data: () => data, league: () => league });
typeToSearch(() => search);
watchStars(() => data && renderTable());

document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  const cat = el.closest<HTMLElement>("[data-cat]")?.dataset["cat"];
  const key = el.closest<HTMLElement>("[data-sort]")?.dataset["sort"];
  if (cat) {
    activeCat = cat as FilterCat;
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
  failed: () => failed,
  retry: () => void load(true),
});

void load();
