import "./styles.css";
import { BEST_TIME_HOURS, WINDOW_HOURS, bestTime, isInWindow } from "../shared/best-time.ts";
import { buildCandles, type HourPoint, type Interval } from "../shared/candles.ts";
import { buildGapLine, gapOrbLabel } from "../shared/gap-line.ts";
import { pickSide, type Pair, type Side } from "../shared/pair.ts";
import { SITE_URL, canonicalPath, homePath, pageTitle, pairPath, parseItemRoute } from "../shared/routes.ts";
import { invertChange, marketView } from "../shared/units.ts";
import { candleUsualRange } from "../shared/usual-range.ts";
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
let showBand = false;
let invalidPath = false;
let amount: number | null = null;

let latest: LatestDocPayload | null = null;
let failed = false;
let store: SeriesStore | null = null;
let item: CompactItemLatest | null = null;
let extraMonths = 0;
let drawRun = 0;
let loadingOlder = false;
let chart: CandleChart | null = null;
/** Hourly prices the best time to trade is worked out from. */
let habits: HourPoint[] | null = null;

function readUrl(): void {
  const r = parseItemRoute(location.pathname, location.search);
  league = r.league;
  wanted = r.wanted;
  unit = r.unit;
  flip = r.flip;
  interval = r.interval;
  showLog = r.showLog;
  showBand = r.showBand;
  invalidPath = r.invalidPath;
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
  const targetUnit = item ? activeUnit(item) : (unit ?? "ex");
  return pairPath({
    itemSlug: wanted,
    unit: targetUnit,
    flip,
    defaultUnit: item ? unitOfItem(item) : null,
    league,
    interval,
    log: showLog,
    band: showBand,
  });
}

function syncUrl(): void {
  if (!invalidPath) history.replaceState(null, "", pageUrl());
}

// ------------------------------------------------------------------ the two orbs and the rate

/** What one of the left item is worth in the right item right now. */
function currentRate(it: CompactItemLatest, u: UnitKey): number | null {
  const p = marketView(it, u, latest!.anchors).price;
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

function renderStats(extra: { vol?: string; d7?: string } = {}): void {
  const box = document.getElementById("stats");
  if (!box || !item || !latest) return;
  const view = marketView(item, activeUnit(item), latest.anchors);
  const stats: Array<{ label: string; html: string; vol?: boolean }> = [];
  if (extra.vol) stats.push({ label: "VOL", html: extra.vol, vol: true });
  const c = view.trust === "g" ? null : view.c24;
  if (c !== null) stats.push({ label: "24H", html: changeHtml(flip ? invertChange(c) : c) });
  if (extra.d7) stats.push({ label: "7D", html: extra.d7 });
  box.innerHTML = stats
    .map(
      (s) =>
        `<div class="stat"><span class="stat-label">${s.label}</span><span class="stat-val${s.vol ? " stat-vol" : ""}">${s.html}</span></div>`,
    )
    .join("");
}

/** Greys the price out when it comes from few or no trades. */
function markTrust(): void {
  const view = marketView(item!, activeUnit(item!), latest!.anchors);
  const box = document.querySelector("#pair .rate-now");
  box?.classList.toggle("is-none", view.trust === "g");
  box?.classList.toggle("is-few", view.trust === "t");
  const note = document.getElementById("chart-note");
  if (note) note.textContent = view.label ?? "";
}

/** One is the natural amount everywhere, including swapped pairs. */
function renderPair(): void {
  const it = item!;
  const u = activeUnit(it);
  if (amount === null) amount = 1;
  const leftName = flip ? ORB_NAMES[u] : UNITS.map((k) => (ORB_IDS[k] === it.id ? ORB_NAMES[k] : "")).join("");

  $("pair").innerHTML = `${sideHtml("left")}
    <div class="rate-now">
      <label class="ask"><input id="amount" type="text" inputmode="decimal" autocomplete="off" aria-label="Amount" value="${plainNumber(amount)}"><span>${leftName ? `${leftName} ` : ""}${leftName ? "buys" : "is worth"}</span></label>
      <output class="num" id="result" for="amount"></output>
    </div>
    ${sideHtml("right")}
    <div class="stats" id="stats"></div>
    <p class="aside" id="aside"></p>`;
  markTrust();
  renderStats();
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
    if (amount === null) amount = 1;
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
  const view = marketView(it, u, latest!.anchors);
  const aside = $("aside");
  if (view.trust === "g") {
    aside.textContent =
      view.age !== undefined
        ? `No trades last hour (${view.age}H old)`
        : "No trades last hour";
    return;
  }
  if (view.unusual) {
    aside.textContent = "Unusual price (left out of chart)";
    return;
  }
  aside.textContent = view.trust === "t" ? "Few trades last hour" : "";
}

function fmtRem(n: number): string {
  return `${Number(n.toFixed(4))}rem`;
}

function renderGapLine(): void {
  const box = document.getElementById("gap-line");
  if (!box) return;
  const focused = (document.activeElement as HTMLElement | null)
    ?.closest<HTMLElement>("[data-gap-unit]")
    ?.dataset["gapUnit"];
  const line = item && latest ? buildGapLine(item, latest.anchors) : null;
  if (!line || !item) {
    if (box.innerHTML !== "") box.innerHTML = "";
    return;
  }
  const selected = activeUnit(item);
  const buttons = line.orbs
    .map((o) => {
      const on = o.unit === selected;
      const cls = [on ? "on" : "", o.isHighest ? "top" : ""].filter(Boolean).join(" ");
      const formatted = fmtNum(o.shownPrice);
      const label = esc(gapOrbLabel(o, item!.n, ORB_FULL_NAMES[o.unit], formatted));
      const smallIcon = iconHtml(o.inverted ? item!.id : ORB_IDS[o.unit]);
      return `<button type="button" data-gap-unit="${o.unit}"${cls ? ` class="${cls}"` : ""} style="--x:${fmtRem(o.xRem)};--x-sm:${fmtRem(o.xNarrowRem)}" aria-pressed="${on}" aria-label="${label}" title="${label}">${iconHtml(ORB_IDS[o.unit])}<b>${formatted}${smallIcon}</b><small>${o.caption}</small></button>`;
    })
    .join("");
  const html = `<div class="gap-line" style="--w:${fmtRem(line.widthRem)};--w-sm:${fmtRem(line.widthNarrowRem)}">${buttons}</div>`;
  if (box.innerHTML !== html) {
    box.innerHTML = html;
    if (focused) box.querySelector<HTMLElement>(`[data-gap-unit="${focused}"]`)?.focus({ preventScroll: true });
  }
}

// ------------------------------------------------------------------ controls

function renderTools(): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset?.["tool"];
  const bandAllowed = interval === "1h" || interval === "4h";
  $("tools").innerHTML = `<div class="tabs left" role="group" aria-label="Chart tools">
      <button type="button" class="log" data-tool="log" aria-pressed="${showLog}" aria-label="Logarithmic scale" title="Equal steps for equal percentages. Useful when a price has multiplied."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3.5V19.5H20.5M2.8 5.5H5M2.8 8.5H5M2.8 13.5H5"/><path d="M7.5 17.5C8.5 10.5 12.5 6.8 20 5.5"/></svg></button>
      <button type="button" class="ruler" data-tool="measure" aria-pressed="${chart?.armed ?? false}" aria-label="Measure a move" title="Measure a move between two points. Or hold Shift and click."><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m3 15.5 12.5-12.5 5.5 5.5L8.5 21ZM7 11.5l2 2M10 8.5l2.7 2.7M13 5.5l2 2"/></svg></button>
      <button type="button" class="band" data-tool="band" aria-pressed="${bandAllowed && showBand}"${bandAllowed ? "" : " disabled"} aria-label="Usual range" title="Where the price mostly was in the last 24 hours"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 9.5C7 3.5 10 4 13 6.5S18.5 9 21 5.5M3 19.5C7 14.5 10 15 13 17.5S18.5 20 21 16.5"/><path d="M3 14.5C7 9 10 9.5 13 12S18.5 14.5 21 11" stroke-dasharray="1.5 3"/></svg></button>
    </div>
    <button type="button" class="swap" data-tool="swap" aria-pressed="${flip}" aria-label="Swap pair" title="Turn the pair around"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h15l-3.5-3.5M20 16H5l3.5 3.5"/></svg></button>
    <div class="tabs right" role="group" aria-label="Interval">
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
  else if (name === "band") {
    if (interval !== "1h" && interval !== "4h") return;
    showBand = !showBand;
  } else if (name === "swap") {
    flip = !flip;
    amount = 1;
  } else if (name.startsWith("i-")) {
    interval = name.slice(2) as Interval;
    extraMonths = 0;
  }
  syncUrl();
  if (name === "swap") {
    habits = null;
    renderPair();
  }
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
    const res = await store!.series(it, u, flip, months);
    points = res.points;
    if (run === drawRun) {
      const note = document.getElementById("chart-note");
      if (note) note.textContent = res.label ?? "";
    }
  } catch {
    if (run === drawRun) $("chart-error").hidden = false;
    return;
  } finally {
    if (run === drawRun) box.removeAttribute("aria-busy");
  }
  if (run !== drawRun) return;
  $("chart-error").hidden = true;

  const candles = buildCandles(points, interval);
  const band = showBand ? candleUsualRange(points, candles, interval) : null;
  chart ??= new CandleChart(box, { needOlder: () => void loadOlder(), armed: renderTools });
  chart.update({
    key,
    candles,
    interval,
    unitLabel: flip ? it.n : ORB_NAMES[u],
    title: flip ? ORB_FULL_NAMES[u] : it.n,
    log: showLog,
    band,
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
    return isInWindow(from, now) ? `<b class="now">now–${until}</b>` : `<b>${formatLocalTime(from)}–${until}</b>`;
  };
  const html = best
    ? `<span title="Learned from the last weeks, newer days count more. On ${best.held} of the last ${best.days} days it cost more in the peak hours.">Low ${part(best.lowSec)} · High ${part(best.highSec)} (~${Math.round(best.gapPct)}%)</span>`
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
  const traded = day.reduce((s, p) => s + p.volDiv, 0);
  const now = points[points.length - 1];
  const week = now ? points.find((p) => p.tsSec === now.tsSec - 168 * 3600) : undefined;
  renderStats({
    ...(traded > 0 ? { vol: `<b>${fmtCompact(traded)}</b>${iconHtml(ORB_IDS.div, "Divine")}` } : {}),
    ...(ok(now) && ok(week) ? { d7: changeHtml((now.value / week.value - 1) * 100) } : {}),
  });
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
      if (!invalidPath) syncUrl();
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
  renderGapLine();
  renderTools();
  void drawChart();
}

function takeLatest(data: LatestDocPayload): void {
  document.getElementById("page-text")?.remove();
  latest = data;
  store = new SeriesStore(league, data.hourId);
  header();
  search.refresh();
}

function useLatest(data: LatestDocPayload): void {
  takeLatest(data);
  showItem();
}

/** Newer prices for the item on screen. What is being typed, focused, measured or looked at stays. */
function renewLatest(data: LatestDocPayload): void {
  const shown = invalidPath ? null : item;
  // An item that gets worth more than one Divine would turn to Divine by itself.
  if (shown) unit = activeUnit(shown);
  takeLatest(data);
  const next = shown ? findItem(shown.id) : undefined;
  if (!next) return showItem();
  item = next;
  syncUrl();
  markTrust();
  writeResult();
  renderGapLine();
  void drawChart();
}

/** Tells search engines which address counts, or that there is nothing to list here. */
function setCanonical(path: string | null): void {
  document.head.querySelectorAll('link[rel="canonical"], meta[name="robots"]').forEach((el) => el.remove());
  const el = document.createElement(path === null ? "meta" : "link");
  if (path === null) {
    el.setAttribute("name", "robots");
    el.setAttribute("content", "noindex");
  } else {
    el.setAttribute("rel", "canonical");
    el.setAttribute("href", SITE_URL + path);
  }
  document.head.append(el);
}

function showItem(): void {
  habits = null;
  if (invalidPath) {
    document.title = "DivView";
    setCanonical(null);
    showState(
      `<h1>This page does not exist</h1><p>Search for an item above, or go to <a href="${homePath(league)}">all items</a>.</p>`,
    );
    return;
  }
  item = findItem(wanted) ?? null;
  if (!item) {
    document.title = "DivView";
    setCanonical(null);
    showState(
      `<h1>Not traded here</h1><p>There is no item called “${esc(wanted)}” on the ${esc(LEAGUE_CONFIG[league].name)} exchange so far. Search for another one above, or go to <a href="${homePath(league)}">all items</a>.</p>`,
    );
    return;
  }
  wanted = item.s;
  rememberItem(item.s);
  document.title = pageTitle(item.s, item.n, activeUnit(item), league);
  setCanonical(canonicalPath(item.s, activeUnit(item), league));
  syncUrl();
  renderAll();
}

/** Shows another pair without loading the page again. Candle size and league stay, Back returns. */
function go(slug: string, next: Omit<Pair, "item"> = { unit: null, flip: false }): void {
  wanted = slug;
  unit = next.unit;
  flip = next.flip;
  invalidPath = false;
  amount = null;
  extraMonths = 0;
  history.pushState(null, "", pageUrl());
  showItem();
  scrollTo(0, 0);
}

async function init(): Promise<void> {
  failed = false;
  header();
  if (!item) showState("<p>Loading prices…</p>");
  try {
    useLatest(await fetchLatest(league));
  } catch {
    failed = true;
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
  const gapUnit = el.closest<HTMLElement>("[data-gap-unit]")?.dataset["gapUnit"] as UnitKey | undefined;
  if (gapUnit) {
    if (item && gapUnit !== activeUnit(item)) go(item.s, { unit: gapUnit, flip });
    return;
  }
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
    if (latest && item && !$("chart-error").hidden) void drawChart();
  },
  onNew: renewLatest,
  failed: () => failed,
  retry: () => void init(),
  busy: () => (item !== null && amount !== 1) || (chart?.measures ?? false),
});

void init();
