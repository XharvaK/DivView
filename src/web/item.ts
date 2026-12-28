import "./styles.css";
import { BEST_TIME_HOURS, WINDOW_HOURS, bestTime, isInWindow } from "../shared/best-time.ts";
import { buildCandles, type HourPoint, type Interval } from "../shared/candles.ts";
import { pickSide, type Pair, type Side } from "../shared/pair.ts";
import { betterRoute, changeIn, invertChange, priceIn } from "../shared/units.ts";
import { mountBrowse } from "./browse.ts";
import { CandleChart } from "./chart.ts";
import { favourites, starHtml, watchStars } from "./favourites.ts";
import { fetchLatest } from "./firestore-client.ts";
import {
  ORB_FULL_NAMES,
  ORB_IDS,
  ORB_NAMES,
  changeHtml,
  esc,
  fmtCompact,
  fmtNum,
  formatLocalTime,
  getQueryLeague,
  iconHtml,
  initLook,
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import { mountSearch, typeToSearch } from "./item-search.ts";
import { keepFresh } from "./live.ts";
import { rememberItem } from "./recent.ts";
import { SeriesStore, monthsBack } from "./series.ts";
import { LEAGUE_CONFIG, type CompactItemLatest, type LatestDocPayload, type LeagueKey, type UnitKey } from "./types.ts";

const INTERVALS: ReadonlyArray<{ key: Interval; label: string; title: string; hours: number }> = [
  // `hours`: how much history to load first. Dragging further back loads the rest.
  { key: "1h", label: "1H", title: "One candle per hour", hours: 9 * 24 },
  { key: "4h", label: "4H", title: "One candle per 4 hours", hours: 16 * 24 },
  { key: "1d", label: "D", title: "One candle per day", hours: Infinity },
  { key: "1w", label: "W", title: "One candle per week", hours: Infinity },
];
const UNITS: readonly UnitKey[] = ["ex", "div", "chaos"];

// What the address says. `wanted` is the item's slug, also when this league has never traded it.
let league: LeagueKey;
let wanted: string;
let unit: UnitKey | null;
let flip: boolean;
let interval: Interval;
let showLog: boolean;
let amount: number | null = null;

let latest: LatestDocPayload | null = null;
let store: SeriesStore | null = null;
let item: CompactItemLatest | null = null;
let extraMonths = 0;
let drawRun = 0;
let loadingOlder = false;
let chart: CandleChart | null = null;
/** Hourly prices the best time to trade is worked out from. */
let habits: HourPoint[] | null = null;

function readUrl(): void {
  const params = new URLSearchParams(location.search);
  league = getQueryLeague();
  wanted = params.get("item") || params.get("id") || "divine-orb";
  unit = UNITS.find((u) => u === params.get("unit")) ?? null;
  flip = params.get("flip") === "1";
  interval = parseInterval(params);
  showLog = params.get("log") === "1";
}

function parseInterval(params: URLSearchParams): Interval {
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

function pageUrl(): string {
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  q.set("item", wanted);
  if (unit) q.set("unit", unit);
  if (flip) q.set("flip", "1");
  if (interval !== "1h") q.set("i", interval);
  if (showLog) q.set("log", "1");
  return `/item.html?${q.toString()}`;
}

function syncUrl(): void {
  history.replaceState(null, "", pageUrl());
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

/** Ids of what is on the left and on the right. */
function sides(): Record<Side, string> {
  const orb = ORB_IDS[activeUnit(item!)];
  return flip ? { left: orb, right: item!.id } : { left: item!.id, right: orb };
}

function sideHtml(side: Side): string {
  const it = item!;
  const id = sides()[side];
  const isItem = id === it.id;
  const name = isItem ? it.n : ORB_FULL_NAMES[activeUnit(it)];
  const button = `<button type="button" class="pick" data-side="${side}" aria-haspopup="dialog" aria-expanded="${browse.side === side}" title="Choose another one">${iconHtml(id)}<span>${esc(name)}<svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 4.3 3.5 3.5 3.5-3.5"/></svg></span></button>`;
  if (!isItem) return `<div class="side">${button}</div>`;
  return `<div class="side"><h1>${button}</h1>${starHtml(it.s, esc(it.n), favourites().has(it.s))}</div>`;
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

  $("pair").innerHTML = `${sideHtml("left")}
    <div class="rate-now ${cls}">
      <label class="ask"><input id="amount" type="text" inputmode="decimal" autocomplete="off" aria-label="Amount" value="${plainNumber(amount)}"><span>${leftName ? `${leftName} ` : ""}${leftName ? "buys" : "is worth"}</span></label>
      <output class="num" id="result" for="amount"></output>
      ${c === null ? "" : `<p class="move">${changeHtml(flip ? invertChange(c) : c)} <span>in 24 h</span></p>`}
    </div>
    ${sideHtml("right")}
    <p class="aside" id="aside"></p>
    <div class="facts" id="facts"></div>
    <p class="best-time" id="best-time"></p>`;
  writeResult();
  renderBestTime();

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
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.["tool"];
  $("tools").innerHTML = `<div class="tabs" role="group" aria-label="Priced in">
      ${unitsFor(it).map((k) => `<button type="button" data-tool="u-${k}" aria-pressed="${k === u}">${ORB_NAMES[k]}</button>`).join("")}
      <button type="button" class="swap" data-tool="swap" aria-pressed="${flip}" title="Turn the pair around"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h15l-3.5-3.5M20 16H5l3.5 3.5"/></svg>Swap</button>
    </div>
    <div class="tabs right" role="group" aria-label="Chart">
      <button type="button" class="ruler" data-tool="measure" aria-pressed="${chart?.armed ?? false}" aria-label="Measure a move" title="Measure a move between two points. Or hold Shift and click."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 15.5 12.5-12.5 5.5 5.5L8.5 21ZM7 11.5l2 2M10 8.5l2.7 2.7M13 5.5l2 2"/></svg></button>
      <button type="button" data-tool="log" aria-pressed="${showLog}" title="Equal steps for equal percentages. Useful when a price has multiplied.">Log</button>
      <i aria-hidden="true"></i>
      ${INTERVALS.map((i) => `<button type="button" data-tool="i-${i.key}" aria-pressed="${i.key === interval}" title="${i.title}">${i.label}</button>`).join("")}
    </div>`;
  if (focused) $("tools").querySelector<HTMLElement>(`[data-tool="${focused}"]`)?.focus();
}

function onTool(name: string): void {
  if (name === "measure") {
    chart?.arm(!chart.armed);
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
  if (name === "swap" || name.startsWith("u-")) habits = null;
  if (name === "swap" || name.startsWith("u-")) renderPair();
  renderTools();
  void drawChart();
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
  const key = [league, it.id, u, flip, interval].join();
  chart?.clearUnless(key);
  let points: HourPoint[];
  try {
    points = await store!.points(it, u, flip, months);
  } catch {
    if (run === drawRun) $("chart-error").hidden = false;
    return;
  } finally {
    if (run === drawRun) box.removeAttribute("aria-busy");
  }
  if (run !== drawRun) return;
  $("chart-error").hidden = true;

  const candles = buildCandles(points, interval);
  chart ??= new CandleChart(box, { needOlder: () => void loadOlder(), armed: renderTools });
  chart.update({
    key,
    candles,
    interval,
    unitLabel: flip ? it.n : ORB_NAMES[u],
    title: flip ? ORB_FULL_NAMES[u] : it.n,
    log: showLog,
  });
  renderFacts(points);
  void learnHabits(it, u, run);
}

/** Needs more history than the chart, so it follows once that is there. */
async function learnHabits(it: CompactItemLatest, u: UnitKey, run: number): Promise<void> {
  try {
    const first = LEAGUE_CONFIG[league].firstMonth;
    const points = await store!.points(it, u, flip, monthsBack(latest!.hourId, BEST_TIME_HOURS, first));
    if (run !== drawRun) return;
    habits = points;
    renderBestTime();
  } catch {
    // The line is an extra. The chart and the price stand without it.
  }
}

function renderBestTime(): void {
  const box = document.getElementById("best-time");
  if (!box) return;
  const now = Date.now() / 1000;
  const best = habits ? bestTime(habits, now) : null;
  const part = (from: number): string => {
    const until = formatLocalTime(from + WINDOW_HOURS * 3600);
    return isInWindow(from, now) ? `<b class="now">now, until ${until}</b>` : `<b>${formatLocalTime(from)} to ${until}</b>`;
  };
  const html = best
    ? `<span title="Learned from the last weeks, newer days count more. On ${best.held} of the last ${best.days} days it did cost more in the dear hours.">Usually cheapest ${part(best.lowSec)}, dearest ${part(best.highSec)}, about ${Math.round(best.gapPct)}% apart</span>`
    : "";
  if (box.innerHTML !== html) box.innerHTML = html;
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
      browse.close();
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
  void drawChart();
}

function useLatest(data: LatestDocPayload): void {
  latest = data;
  store = new SeriesStore(league, data.hourId);
  header();
  search.refresh();
  showItem();
}

function showItem(): void {
  habits = null;
  item = findItem(wanted) ?? null;
  if (!item) {
    document.title = "DivView";
    showState(
      `<h1>Not traded here</h1><p>There is no item called “${esc(wanted)}” on the ${esc(LEAGUE_CONFIG[league].name)} exchange so far. Search for another one above, or go to <a href="${league === "hc" ? "/?league=hc" : "/"}">all items</a>.</p>`,
    );
    return;
  }
  wanted = item.s;
  rememberItem(item.s);
  document.title = `${item.n} · DivView`;
  syncUrl();
  renderAll();
}

/** Shows another pair without loading the page again. Candle size and league stay, Back returns. */
function go(slug: string, next: Omit<Pair, "item"> = { unit: null, flip: false }): void {
  wanted = slug;
  unit = next.unit;
  flip = next.flip;
  amount = null;
  extraMonths = 0;
  history.pushState(null, "", pageUrl());
  showItem();
  scrollTo(0, 0);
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

const browse = mountBrowse($("browse"), {
  data: () => latest,
  league: () => league,
  current: (side) => (item ? sides()[side] : null),
  anchor: (side) => document.querySelector<HTMLElement>(`[data-side="${side}"]`),
  onPick: (side, picked) => {
    const now = sides();
    const pair = pickSide(now.left, now.right, side, picked.id);
    go(findItem(pair.item)!.s, pair);
    document.querySelector<HTMLElement>(`[data-side="${side}"]`)?.focus({ preventScroll: true });
  },
});

readUrl();
initLook();
renderFooter();
header();

const search = mountSearch($("header-search"), {
  data: () => latest,
  league: () => league,
  current: () => item?.s ?? null,
  onPick: (it, inOrb) => go(it.s, { unit: inOrb, flip: false }),
});
// While the list under an orb is open, typing belongs to that one.
typeToSearch(() => (browse.side ? browse : search));
watchStars();

addEventListener("popstate", () => {
  const before = league;
  readUrl();
  browse.close();
  amount = null;
  extraMonths = 0;
  if (latest && league === before) return showItem();
  latest = null;
  item = null;
  void init();
});

document.addEventListener("click", (e) => {
  const el = e.target as HTMLElement;
  const tool = el.closest<HTMLElement>("[data-tool]")?.dataset["tool"];
  if (tool) return onTool(tool);
  const side = el.closest<HTMLElement>("[data-side]")?.dataset["side"];
  if (side) return browse.toggle(side as Side);
  if (el.id === "retry") void init();
  if (el.id === "chart-retry") void drawChart();
});

keepFresh({
  current: () => (latest ? { league, data: latest } : null),
  onTick: () => {
    header();
    renderBestTime();
  },
  onNew: (data) => {
    const typing = document.activeElement?.id === "amount";
    if (typing) return;
    useLatest(data);
  },
});

void init();
