import "./styles.css";
import { buildCandles, type HourPoint, type Interval } from "../shared/candles.ts";
import { betterRoute, changeIn, invertChange, priceIn } from "../shared/units.ts";
import { CandleChart, type CompareLine } from "./chart.ts";
import { favourites, starHtml, toggleFavourite } from "./favourites.ts";
import { fetchLatest } from "./firestore-client.ts";
import {
  ORB_FULL_NAMES,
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
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import { focusOnSlash, mountItemSearch } from "./item-search.ts";
import { keepFresh } from "./live.ts";
import { SeriesStore, monthsBack } from "./series.ts";
import { LEAGUE_CONFIG, type CompactItemLatest, type LatestDocPayload, type LeagueKey, type UnitKey } from "./types.ts";

const INTERVALS: ReadonlyArray<{ key: Interval; label: string; title: string; hours: number }> = [
  // `hours`: how much history to load first. Dragging further back loads the rest.
  { key: "1h", label: "1H", title: "One candle per hour", hours: 9 * 24 },
  { key: "4h", label: "4H", title: "One candle per 4 hours", hours: 16 * 24 },
  { key: "1d", label: "D", title: "One candle per day", hours: Infinity },
  { key: "1w", label: "W", title: "One candle per week", hours: Infinity },
];
const COMPARE_COLORS = ["var(--gold)", "var(--cmp2)", "var(--cmp3)"] as const;
const UNITS: readonly UnitKey[] = ["ex", "div", "chaos"];

const params = new URLSearchParams(location.search);
let league: LeagueKey = getQueryLeague();
const wanted = params.get("item") || params.get("id") || "divine-orb";
let unit: UnitKey | null = UNITS.find((u) => u === params.get("unit")) ?? null;
let flip = params.get("flip") === "1";
let interval: Interval = parseInterval();
let showLog = params.get("log") === "1";
let compareSlugs = (params.get("cmp") || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 2);
let amount: number | null = null;

let latest: LatestDocPayload | null = null;
let store: SeriesStore | null = null;
let item: CompactItemLatest | null = null;
let extraMonths = 0;
let drawRun = 0;
let loadingOlder = false;
let chart: CandleChart | null = null;

function parseInterval(): Interval {
  const hit = INTERVALS.find((i) => i.key === params.get("i"));
  if (hit) return hit.key;
  // Links shared before candles existed carry a time span instead.
  const span = params.get("span");
  return span === "league" ? "1d" : span === "168" || span === "720" ? "4h" : "1h";
}

const $ = (id: string): HTMLElement => document.getElementById(id)!;

function findItem(slugOrId: string): CompactItemLatest | undefined {
  return latest?.items.find((it) => it.s === slugOrId) ?? latest?.items.find((it) => it.id === slugOrId);
}

function unitsFor(it: CompactItemLatest): UnitKey[] {
  return UNITS.filter((u) => ORB_IDS[u] !== it.id);
}

function activeUnit(it: CompactItemLatest): UnitKey {
  const allowed = unitsFor(it);
  if (unit && allowed.includes(unit)) return unit;
  const usual = unitOfItem(it);
  return allowed.includes(usual) ? usual : allowed[0]!;
}

function syncUrl(): void {
  if (!item) return;
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  q.set("item", item.s);
  if (unit) q.set("unit", unit);
  if (flip) q.set("flip", "1");
  if (interval !== "1h") q.set("i", interval);
  if (showLog) q.set("log", "1");
  if (compareSlugs.length > 0) q.set("cmp", compareSlugs.join(","));
  history.replaceState(null, "", `/item.html?${q.toString()}`);
}

// ------------------------------------------------------------------ the two orbs and the rate

/** What one of the left item is worth in the right item right now. */
function currentRate(it: CompactItemLatest, u: UnitKey): number | null {
  const p = priceIn(it, u, latest!.anchors);
  return p === null || p <= 0 ? null : flip ? 1 / p : p;
}

function plainNumber(n: number): string {
  if (n >= 100) return Math.round(n).toLocaleString("en-US");
  return String(Number(n.toPrecision(3)));
}

function parseAmount(raw: string): number | null {
  const n = Number(raw.replace(/[\s,]/g, ""));
  return raw.trim() !== "" && Number.isFinite(n) && n > 0 && n <= 1e9 ? n : null;
}

/** One is the natural amount, unless one is worth next to nothing. Then a round number reads better. */
function startAmount(rate: number | null): number {
  if (rate === null || rate >= 0.01) return 1;
  return 10 ** Math.ceil(-Math.log10(rate));
}

function sideHtml(kind: "item" | "orb", it: CompactItemLatest, u: UnitKey): string {
  if (kind === "orb") {
    return `<a class="side" href="${itemHref(ORB_SLUGS[u], league)}">${iconHtml(ORB_IDS[u])}<span>${ORB_FULL_NAMES[u]}</span></a>`;
  }
  // The three orbs are always at the top of the start page, so there is nothing to pin.
  const star = UNITS.some((k) => ORB_IDS[k] === it.id) ? "" : starHtml(it.s, esc(it.n), favourites().has(it.s));
  return `<div class="side">${iconHtml(it.id)}<h1>${esc(it.n)}${star}</h1></div>`;
}

function renderPair(): void {
  const it = item!;
  const u = activeUnit(it);
  const rate = currentRate(it, u);
  if (amount === null) amount = startAmount(rate);
  const gap = it.t === "g";
  const c = gap ? null : changeIn(it, u, latest!.anchors);
  const leftName = flip ? ORB_NAMES[u] : UNITS.map((k) => (ORB_IDS[k] === it.id ? ORB_NAMES[k] : "")).join("");
  const cls = gap ? "is-none" : it.t === "t" ? "is-few" : "";

  $("pair").innerHTML = `${sideHtml(flip ? "orb" : "item", it, u)}
    <div class="rate-now ${cls}">
      <label class="ask"><input id="amount" type="text" inputmode="decimal" autocomplete="off" aria-label="Amount" value="${plainNumber(amount)}"><span>${leftName ? `${leftName} ` : ""}${leftName ? "buys" : "is worth"}</span></label>
      <output class="num" id="result" for="amount"></output>
      ${c === null ? "" : `<p class="move">${changeHtml(flip ? invertChange(c) : c)} <span>in 24 h</span></p>`}
    </div>
    ${sideHtml(flip ? "item" : "orb", it, u)}
    <p class="aside" id="aside"></p>`;
  writeResult();

  const input = $("amount") as HTMLInputElement;
  const fit = (): void => {
    input.style.width = `${Math.max(1, input.value.length) + 0.6}ch`;
  };
  fit();
  input.addEventListener("focus", () => input.select());
  input.addEventListener("input", () => {
    fit();
    amount = parseAmount(input.value);
    writeResult();
  });
  input.addEventListener("blur", () => {
    if (amount === null) amount = startAmount(currentRate(it, activeUnit(it)));
    input.value = plainNumber(amount);
    fit();
    writeResult();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") input.blur();
  });
}

function writeResult(): void {
  const it = item!;
  const u = activeUnit(it);
  const rate = currentRate(it, u);
  const out = $("result");
  const text = rate === null || amount === null ? "·" : fmtNum(rate * amount);
  out.textContent = text;
  out.dataset["len"] = text.length > 9 ? "xl" : text.length > 6 ? "l" : "s";

  // While the amount is being retyped the line below stays as it is, so nothing jumps.
  if (amount === null) return;
  const aside = $("aside");
  if (it.t === "g") {
    aside.textContent =
      it.age !== undefined
        ? `No trades last hour. Last known price, ${it.age} ${it.age === 1 ? "hour" : "hours"} old.`
        : "No trades last hour.";
    return;
  }
  if (it.un === 1) {
    aside.textContent = "Unusual price: more than 5 times away from the last 24 hours. Left out of the chart.";
    return;
  }
  const own = UNITS.find((k) => ORB_IDS[k] === it.id);
  const route = own ? (flip ? betterRoute(u, own, latest!.anchors) : betterRoute(own, u, latest!.anchors)) : null;
  if (route) {
    aside.innerHTML = `<span class="route" title="Two trades instead of one, at last hour's average prices. Gold fees are not included.">${iconHtml(ORB_IDS[route.via])}Through ${ORB_NAMES[route.via]}: about ${fmtNum(route.rate * amount)}, ${Math.round(route.gainPct)}% more</span>`;
    return;
  }
  aside.textContent = it.t === "t" ? "Few trades last hour, so this price can jump." : "";
}

// ------------------------------------------------------------------ controls

function renderTools(): void {
  const it = item!;
  const u = activeUnit(it);
  const comparing = compareSlugs.length > 0;
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.["tool"];
  $("tools").innerHTML = `<div class="tabs" role="group" aria-label="Priced in">
      ${unitsFor(it).map((k) => `<button type="button" data-tool="u-${k}" aria-pressed="${k === u}">${ORB_NAMES[k]}</button>`).join("")}
      <button type="button" class="swap" data-tool="swap" aria-pressed="${flip}" title="Turn the pair around"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h15l-3.5-3.5M20 16H5l3.5 3.5"/></svg>Swap</button>
    </div>
    <div class="tabs right" role="group" aria-label="Chart">
      <button type="button" data-tool="compare" aria-expanded="${!$("compare").hidden}" aria-controls="compare">Compare</button>
      <button type="button" data-tool="log" aria-pressed="${showLog && !comparing}"${comparing ? " disabled" : ""} title="Equal steps for equal percentages. Useful when a price has multiplied.">Log</button>
      <i aria-hidden="true"></i>
      ${INTERVALS.map((i) => `<button type="button" data-tool="i-${i.key}" aria-pressed="${i.key === interval}" title="${i.title}">${i.label}</button>`).join("")}
    </div>`;
  if (focused) $("tools").querySelector<HTMLElement>(`[data-tool="${focused}"]`)?.focus();
}

function onTool(name: string): void {
  if (name === "compare") {
    const box = $("compare");
    box.hidden = !box.hidden;
    renderTools();
    if (!box.hidden) box.querySelector("input")?.focus();
    return;
  }
  if (name === "log") showLog = !showLog;
  else if (name === "swap") {
    const rate = item ? currentRate(item, activeUnit(item)) : null;
    // Turn the question around too: "1 Divine buys 359 Exalted" becomes "359 Exalted buys 1 Divine".
    amount = rate !== null && amount !== null ? rate * amount : null;
    flip = !flip;
  } else if (name.startsWith("u-")) {
    unit = name.slice(2) as UnitKey;
    amount = null;
  } else if (name.startsWith("i-")) {
    interval = name.slice(2) as Interval;
    extraMonths = 0;
  }
  syncUrl();
  if (name === "swap" || name.startsWith("u-")) renderPair();
  renderTools();
  void drawChart();
}

function renderCompareChips(): void {
  const chips = $("compare-chips");
  chips.innerHTML = compareSlugs
    .map((slug, i) => {
      const name = esc(findItem(slug)?.n ?? slug);
      return `<span class="chip"><i style="background:${COMPARE_COLORS[i + 1]}"></i>${name}<button type="button" data-remove="${esc(slug)}" aria-label="Remove ${name}">×</button></span>`;
    })
    .join("");
  $("compare-search").hidden = compareSlugs.length >= 2;
  if (compareSlugs.length > 0) $("compare").hidden = false;
}

// ------------------------------------------------------------------ chart

function currentMonths(): string[] {
  const cfg = INTERVALS.find((i) => i.key === interval)!;
  const first = LEAGUE_CONFIG[league].firstMonth;
  const all = monthsBack(latest!.hourId, 24 * 3660, first);
  if (cfg.hours === Infinity) return all;
  return all.slice(0, monthsBack(latest!.hourId, cfg.hours, first).length + extraMonths);
}

async function drawChart(): Promise<void> {
  const run = ++drawRun;
  const it = item!;
  const u = activeUnit(it);
  const months = currentMonths();
  const box = $("chart");
  box.setAttribute("aria-busy", "true");
  let points: HourPoint[];
  let others: Array<{ name: string; points: HourPoint[] }>;
  try {
    [points, others] = await Promise.all([
      store!.points(it, u, flip, months),
      Promise.all(
        compareSlugs
          .map((s) => findItem(s))
          .filter((x): x is CompactItemLatest => x !== undefined)
          .map(async (x) => ({ name: x.n, points: await store!.points(x, u, false, months) })),
      ),
    ]);
  } catch {
    if (run === drawRun) $("facts").innerHTML = `<p>The chart could not be loaded. <button type="button" id="chart-retry">Try again</button></p>`;
    return;
  } finally {
    if (run === drawRun) box.removeAttribute("aria-busy");
  }
  if (run !== drawRun) return;

  const candles = buildCandles(points, interval);
  const compare: CompareLine[] =
    others.length === 0
      ? []
      : [{ name: it.n, points }, ...others].map((s, i) => {
          const byStart = new Map(buildCandles(s.points, interval).map((c) => [c.endSec, c.close]));
          return { name: s.name, color: COMPARE_COLORS[i]!, values: candles.map((c) => byStart.get(c.endSec) ?? null) };
        });

  chart ??= new CandleChart(box, () => void loadOlder());
  chart.update({
    key: [league, it.id, u, flip, interval, compare.length > 0].join(),
    candles,
    interval,
    unitLabel: flip ? it.n : ORB_NAMES[u],
    title: flip ? ORB_FULL_NAMES[u] : it.n,
    log: showLog,
    compare,
  });
  renderFacts(points);
}

async function loadOlder(): Promise<void> {
  if (loadingOlder || !store || store.olderMonths(currentMonths()).length === 0) return;
  loadingOlder = true;
  extraMonths++;
  try {
    await drawChart();
  } finally {
    loadingOlder = false;
  }
}

function renderFacts(points: readonly HourPoint[]): void {
  const ok = (p: HourPoint | undefined): p is HourPoint & { value: number } =>
    p !== undefined && p.value !== null && !p.unusual;
  const day = points.slice(-24);
  const prices = day.filter(ok).map((p) => p.value);
  const facts: string[] = [];
  if (prices.length > 1) {
    facts.push(`24 h range <b>${fmtNum(Math.min(...prices))}</b> to <b>${fmtNum(Math.max(...prices))}</b>`);
  }
  const now = points[points.length - 1];
  const week = points[points.length - 169];
  if (ok(now) && ok(week)) facts.push(`7 days ${changeHtml((now.value / week.value - 1) * 100)}`);
  const traded = day.reduce((s, p) => s + p.volDiv, 0);
  if (traded > 0) facts.push(`Traded in 24 h <b>${fmtCompact(traded)}</b> Divine`);
  $("facts").innerHTML = facts.map((f) => `<p>${f}</p>`).join("");
}

// ------------------------------------------------------------------ page

function header(): void {
  renderHeader({
    league,
    latestHourId: latest?.hourId ?? null,
    onLeague: (next) => {
      league = next;
      latest = null;
      void init();
    },
  });
}

function showState(html: string): void {
  $("stage").classList.add("is-state");
  $("state").innerHTML = html;
}

function renderAll(): void {
  $("stage").classList.remove("is-state");
  renderPair();
  renderTools();
  renderCompareChips();
  void drawChart();
}

function useLatest(data: LatestDocPayload): void {
  latest = data;
  store = new SeriesStore(league, data.hourId);
  const slug = item?.s ?? wanted;
  item = findItem(slug) ?? null;
  header();
  if (!item) {
    document.title = "DivView";
    showState(
      `<h1>Not traded here</h1><p>There is no item called “${esc(slug)}” on the ${esc(LEAGUE_CONFIG[league].name)} exchange so far. Search for another one above, or go to <a href="${league === "hc" ? "/?league=hc" : "/"}">all items</a>.</p>`,
    );
    return;
  }
  compareSlugs = compareSlugs.filter((s) => s !== item!.s && findItem(s) !== undefined);
  document.title = `${item.n} · DivView`;
  syncUrl();
  renderAll();
}

async function init(): Promise<void> {
  header();
  if (!item) showState("<p>Loading prices…</p>");
  try {
    useLatest(await fetchLatest(league));
  } catch {
    showState(`<h1>No connection to the prices</h1><p>They could not be loaded just now. <button type="button" id="retry">Try again</button></p>`);
  }
}

initLook();
renderFooter();
header();

focusOnSlash(
  mountItemSearch($("header-search"), {
    label: "Find an item",
    placeholder: "Search",
    items: () => latest?.items ?? [],
    onPick: (it) => {
      location.href = itemHref(it.s, league);
    },
  }),
);
mountItemSearch($("compare-search"), {
  label: "Add an item to compare",
  items: () => (latest?.items ?? []).filter((it) => it.s !== item?.s && !compareSlugs.includes(it.s)),
  onPick: (it) => {
    compareSlugs = [...compareSlugs, it.s].slice(0, 2);
    syncUrl();
    renderCompareChips();
    renderTools();
    void drawChart();
  },
});

document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  const tool = el.closest<HTMLElement>("[data-tool]")?.dataset["tool"];
  if (tool) return onTool(tool);
  const star = el.closest<HTMLElement>("[data-fav]");
  if (star) {
    star.setAttribute("aria-pressed", String(toggleFavourite(star.dataset["fav"]!)));
    return;
  }
  const gone = el.closest<HTMLElement>("[data-remove]")?.dataset["remove"];
  if (gone) {
    compareSlugs = compareSlugs.filter((s) => s !== gone);
    syncUrl();
    renderCompareChips();
    renderTools();
    void drawChart();
    return;
  }
  if (el.id === "retry") void init();
  if (el.id === "chart-retry") void drawChart();
});

keepFresh({
  current: () => (latest ? { league, data: latest } : null),
  onTick: header,
  onNew: (data) => {
    const typing = document.activeElement?.id === "amount";
    if (typing) return;
    useLatest(data);
  },
});

void init();
