import "./styles.css";
import { appendOrUpdateCurrentPoint, computeRangeExtremes } from "../shared/item-stats.ts";
import { PAIR_DIV_CHAOS_ID } from "../shared/types.ts";
import { renderPriceChart, type ChartPoint, type CompareSeries } from "./chart.ts";
import { fetchDaily, fetchHistoryMonth, fetchLatest, fetchTodayCategory } from "./firestore-client.ts";
import {
  ORB_CODES,
  ORB_IDS,
  ORB_NAMES,
  changeHtml,
  esc,
  fmtNum,
  getQueryLeague,
  iconHtml,
  initLook,
  itemDocSlug,
  pricedHtml,
  renderFooter,
  renderHeader,
  unitOfItem,
} from "./format.ts";
import {
  CATEGORY_NAMES,
  type CategoryName,
  type CompactItemLatest,
  type DailyTuple,
  type HourTuple,
  type LatestDocPayload,
  type LeagueKey,
  type UnitKey,
} from "./types.ts";

const DEFAULT_ITEM_ID = "Metadata/Items/Currency/CurrencyFractureRare";

type SpanKey = "24" | "48" | "168" | "720" | "league";
const SPANS: ReadonlyArray<[SpanKey, string]> = [
  ["24", "Day"],
  ["48", "2 days"],
  ["168", "7 days"],
  ["720", "30 days"],
  ["league", "League"],
];

interface RawSeriesData {
  hours: Map<number, HourTuple>;
  days: Map<string, DailyTuple>;
}

const params = new URLSearchParams(location.search);
let league: LeagueKey = getQueryLeague();
let itemParam: string = params.get("item") || "";
let legacyIdParam: string = params.get("id") || "";
let itemId: string = legacyIdParam || DEFAULT_ITEM_ID;
let unit: UnitKey | null = parseUnit(params.get("unit"));
let span: SpanKey = parseSpan(params.get("span"));
let showLog = params.get("log") === "1";
let compareTokens: string[] = (params.get("cmp") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, 2);

let latestData: LatestDocPayload | null = null;
const todayCache = new Map<CategoryName, Promise<Record<string, Record<string, HourTuple>>>>();
const seriesCache = new Map<string, Promise<RawSeriesData>>();
let anchorRates: { divEx: RawSeriesData; chaosEx: RawSeriesData; divC: RawSeriesData } | null = null;
let moreOpen = false;

function parseUnit(raw: string | null): UnitKey | null {
  return raw === "ex" || raw === "div" || raw === "chaos" ? raw : null;
}

function parseSpan(raw: string | null): SpanKey {
  if (raw === "24" || raw === "48" || raw === "168" || raw === "720" || raw === "league") return raw;
  return "48";
}

function resolveItemFromLatest(
  data: LatestDocPayload,
  slugOrId: string,
): CompactItemLatest | undefined {
  return (
    data.items.find((it) => it.s === slugOrId) ??
    data.items.find((it) => it.id === slugOrId)
  );
}

function syncUrl(): void {
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  const currentSlug = latestData?.items.find((it) => it.id === itemId)?.s;
  if (currentSlug) {
    q.set("item", currentSlug);
  } else {
    q.set("id", itemId);
  }
  if (unit) q.set("unit", unit);
  if (span !== "48") q.set("span", span);
  if (showLog) q.set("log", "1");
  if (compareTokens.length > 0) {
    const cmpSlugs = compareTokens.map((tok) => {
      const hit = latestData?.items.find((it) => it.id === tok || it.s === tok);
      return hit?.s ?? tok;
    });
    q.set("cmp", cmpSlugs.join(","));
  }
  history.replaceState(null, "", `item.html?${q.toString()}`);
}

function monthsForSpan(latestHourId: number, activeSpan: SpanKey): string[] {
  const end = new Date(latestHourId * 1000);
  const startHours = activeSpan === "24" ? 48 : activeSpan === "48" ? 72 : activeSpan === "168" ? 200 : 760;
  const start = new Date((latestHourId - startHours * 3600) * 1000);
  const out: string[] = [];
  const cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  const limit = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
  while (cursor <= limit) {
    out.push(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out;
}

function getTodayCategory(cat: CategoryName): Promise<Record<string, Record<string, HourTuple>>> {
  const hit = todayCache.get(cat);
  if (hit) return hit;
  const p = fetchTodayCategory(league, cat).then((doc) => doc?.items ?? {});
  todayCache.set(cat, p);
  return p;
}

async function loadSeriesById(
  id: string,
  catName: CategoryName,
  latestHourId: number,
): Promise<RawSeriesData> {
  const key = `${league}:${id}:${span}`;
  const cached = seriesCache.get(key);
  if (cached) return cached;

  const task = (async (): Promise<RawSeriesData> => {
    const hours = new Map<number, HourTuple>();
    const days = new Map<string, DailyTuple>();
    const slug = itemDocSlug(id);

    if (span === "league") {
      const d = await fetchDaily(league, slug);
      if (d) {
        for (const [k, tuple] of Object.entries(d.days)) {
          days.set(k, tuple);
        }
      }
      return { hours, days };
    }

    const months = monthsForSpan(latestHourId, span);
    const [todayItems, ...histDocs] = await Promise.all([
      getTodayCategory(catName),
      ...months.map((m) => fetchHistoryMonth(league, slug, m)),
    ]);

    for (const hDoc of histDocs) {
      if (!hDoc) continue;
      for (const [hKey, tuple] of Object.entries(hDoc.hours)) {
        const hId = Number(hKey);
        if (Number.isFinite(hId)) hours.set(hId, tuple);
      }
    }
    const todayHours = todayItems[id];
    if (todayHours) {
      for (const [hKey, tuple] of Object.entries(todayHours)) {
        const hId = Number(hKey);
        if (Number.isFinite(hId)) hours.set(hId, tuple);
      }
    }
    return { hours, days };
  })();

  seriesCache.set(key, task);
  return task;
}

async function loadItemSeries(item: CompactItemLatest, latestHourId: number): Promise<RawSeriesData> {
  return loadSeriesById(item.id, CATEGORY_NAMES[item.cat] ?? "currency", latestHourId);
}

function convertExToUnit(
  priceEx: number | null,
  target: UnitKey,
  tsKey: number | string,
  isDaily: boolean,
): number | null {
  if (priceEx === null || !Number.isFinite(priceEx)) return null;
  if (target === "ex") return priceEx;
  const src = target === "div" ? anchorRates?.divEx : anchorRates?.chaosEx;
  let rate: number | null = null;
  if (src) {
    if (isDaily) {
      rate = src.days.get(String(tsKey))?.[1] ?? null;
    } else {
      rate = src.hours.get(Number(tsKey))?.[0] ?? null;
    }
  }
  if (rate === null || rate <= 0) {
    rate = target === "div" ? latestData?.anchors.divEx.p ?? null : latestData?.anchors.chaosEx.p ?? null;
  }
  if (rate === null || rate <= 0) return null;
  return priceEx / rate;
}

function shortHourLabel(tsSec: number): string {
  return new Date(tsSec * 1000).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function fullHourLabel(tsSec: number): string {
  return new Date(tsSec * 1000).toLocaleString(undefined, {
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function shortDayLabel(dayUtc: string): string {
  return new Date(`${dayUtc}T12:00:00Z`).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
  });
}

function buildPoints(
  data: RawSeriesData,
  targetUnit: UnitKey,
  latestHourId: number,
  directMode: "normal" | "divC" | "chaosDiv" = "normal",
): ChartPoint[] {
  const applyMode = (rawVal: number | null, tsKey: number | string, isDaily: boolean): number | null => {
    if (rawVal === null || !Number.isFinite(rawVal) || rawVal <= 0) return null;
    if (directMode === "divC") return rawVal;
    if (directMode === "chaosDiv") return 1 / rawVal;
    return convertExToUnit(rawVal, targetUnit, tsKey, isDaily);
  };

  if (span === "league") {
    const keys = [...data.days.keys()].sort();
    return keys.map((dayUtc) => {
      const tuple = data.days.get(dayUtc)!;
      return {
        tsSec: Math.floor(Date.parse(`${dayUtc}T12:00:00Z`) / 1000),
        labelShort: shortDayLabel(dayUtc),
        labelFull: shortDayLabel(dayUtc),
        value: applyMode(tuple[1], dayUtc, true),
        volDiv: tuple[2],
        trust: tuple[4] > 0 ? 2 : tuple[1] !== null ? 1 : 0,
        unusual: false,
      };
    });
  }

  const count = Number(span);
  const startHour = latestHourId - (count - 1) * 3600;
  // Find earliest known hour in range to avoid lots of empty leading space on a young league.
  const sortedKeys = [...data.hours.keys()].sort((a, b) => a - b);
  const effectiveStart =
    sortedKeys.length > 0 && sortedKeys[0]! > startHour ? sortedKeys[0]! : startHour;
  const pts: ChartPoint[] = [];
  for (let h = effectiveStart; h <= latestHourId; h += 3600) {
    const tuple = data.hours.get(h);
    const pEx = tuple ? tuple[0] : null;
    const isUnusual = tuple ? (tuple[5] & 1) !== 0 : false;
    pts.push({
      tsSec: h,
      labelShort: shortHourLabel(h),
      labelFull: fullHourLabel(h),
      value: applyMode(pEx, h, false),
      volDiv: tuple ? tuple[1] : 0,
      trust: tuple ? tuple[3] : 0,
      unusual: isUnusual,
    });
  }
  return pts;
}

function buildUnitsPerHour(data: RawSeriesData, latestHourId: number): number {
  if (span === "league") {
    const vals = [...data.days.values()];
    if (vals.length === 0) return 0;
    const totalUnits = vals.reduce((s, d) => s + d[3], 0);
    return Math.round(totalUnits / (vals.length * 24));
  }
  const count = Number(span);
  const startHour = latestHourId - (count - 1) * 3600;
  let sum = 0;
  let hours = 0;
  for (let h = startHour; h <= latestHourId; h += 3600) {
    const tuple = data.hours.get(h);
    if (tuple) {
      sum += tuple[2];
      hours++;
    }
  }
  return hours > 0 ? Math.round(sum / hours) : 0;
}

function renderItemNote(item: CompactItemLatest): void {
  const el = document.getElementById("item-note");
  if (!el) return;
  if (item.t === "g") {
    el.className = "card note item-note visible few-note";
    el.textContent =
      item.age !== undefined
        ? `No trade in the last hour. Showing the last known price from ${item.age} ${item.age === 1 ? "hour" : "hours"} ago.`
        : "No trade in the last hour.";
    return;
  }
  if (item.un === 1) {
    el.className = "card note item-note visible";
    el.textContent =
      "Unusual price, more than 5 times from the 24-hour median. Left out of the chart scale.";
    return;
  }
  if (item.t === "t") {
    el.className = "card note item-note visible few-note";
    el.textContent = "Few trades this hour (under 25 Divine). Prices swing more when few trade.";
    return;
  }
  el.className = "card note item-note";
  el.textContent = "";
}

async function ensureAnchorRates(data: LatestDocPayload): Promise<void> {
  const byId = new Map(data.items.map((it) => [it.id, it]));
  const divItem = byId.get(ORB_IDS.div);
  const chaosItem = byId.get(ORB_IDS.chaos);
  if (divItem && chaosItem) {
    const [divEx, chaosEx, divC] = await Promise.all([
      loadItemSeries(divItem, data.hourId),
      loadItemSeries(chaosItem, data.hourId),
      loadSeriesById(PAIR_DIV_CHAOS_ID, "currency", data.hourId),
    ]);
    anchorRates = { divEx, chaosEx, divC };
  }
}

async function draw(): Promise<void> {
  if (!latestData) return;
  const byId = new Map(latestData.items.map((it) => [it.id, it]));
  let item = itemParam
    ? resolveItemFromLatest(latestData, itemParam)
    : byId.get(itemId);
  if (!item) {
    item =
      byId.get(DEFAULT_ITEM_ID) ??
      latestData.items.find((it) => it.t === "s" && it.id !== ORB_IDS.ex && it.id !== ORB_IDS.div && it.id !== ORB_IDS.chaos) ??
      latestData.items[0];
    if (!item) return;
  }
  itemId = item.id;
  itemParam = item.s;

  const activeUnit: UnitKey = unit ?? unitOfItem(item);
  if (item.id === ORB_IDS.div && activeUnit === "div") unit = "ex";
  if (item.id === ORB_IDS.chaos && activeUnit === "chaos") unit = "ex";
  const finalUnit: UnitKey = unit ?? unitOfItem(item);

  document.title = `${item.n} · DivView`;
  renderItemNote(item);

  await ensureAnchorRates(latestData);

  const directMode: "normal" | "divC" | "chaosDiv" =
    item.id === ORB_IDS.div && finalUnit === "chaos" && anchorRates && (anchorRates.divC.hours.size > 0 || anchorRates.divC.days.size > 0)
      ? "divC"
      : item.id === ORB_IDS.chaos && finalUnit === "div" && anchorRates && (anchorRates.divC.hours.size > 0 || anchorRates.divC.days.size > 0)
        ? "chaosDiv"
        : "normal";

  const isGapNow = item.t === "g";
  const isFewNow = item.t === "t";
  let headPrice: number | null =
    finalUnit === "div" ? item.pDiv : finalUnit === "chaos" ? item.pC : item.pEx;
  let headChange: number | null = isGapNow ? null : item.c24;
  if (item.id === ORB_IDS.div && finalUnit === "chaos" && latestData.anchors.divC.p !== null) {
    headPrice = latestData.anchors.divC.p;
    headChange = latestData.anchors.divC.c24;
  } else if (item.id === ORB_IDS.chaos && finalUnit === "div" && latestData.anchors.divC.p !== null && latestData.anchors.divC.p > 0) {
    headPrice = 1 / latestData.anchors.divC.p;
  }

  const mainSeries =
    directMode === "normal"
      ? await loadItemSeries(item, latestData.hourId)
      : anchorRates!.divC;
  const rawPoints = buildPoints(mainSeries, finalUnit, latestData.hourId, directMode);
  const dailyKeys = span === "league" ? [...mainSeries.days.keys()].sort() : [];
  const lastDailyDayUtc = dailyKeys.length > 0 ? dailyKeys[dailyKeys.length - 1]! : null;
  const currentDayUtc = new Date(latestData.hourId * 1000).toISOString().slice(0, 10);
  const points = appendOrUpdateCurrentPoint(
    rawPoints,
    {
      tsSec: latestData.hourId,
      dayUtc: currentDayUtc,
      labelFull: fullHourLabel(latestData.hourId),
      value: headPrice,
      isUnusual: item.un === 1,
      isGap: isGapNow,
    },
    span === "league",
    lastDailyDayUtc,
  );

  const compareSeries: CompareSeries[] = [];
  const validCompareIds = compareTokens
    .map((tok) => resolveItemFromLatest(latestData!, tok)?.id)
    .filter((cid): cid is string => cid !== undefined && cid !== item!.id && byId.has(cid));
  compareTokens = validCompareIds.map((cid) => byId.get(cid)!.s);
  if (validCompareIds.length > 0) {
    const colors = ["var(--gold)", "var(--cmp2)", "var(--cmp3)"];
    compareSeries.push({
      name: item.n,
      color: colors[0]!,
      values: points.map((p) => p.value),
      unusual: points.map((p) => p.unusual),
    });
    const extras = await Promise.all(
      validCompareIds.map(async (cid, idx) => {
        const extraItem = byId.get(cid)!;
        const extraData = await loadItemSeries(extraItem, latestData!.hourId);
        const extraPts = buildPoints(extraData, finalUnit, latestData!.hourId);
        const byTs = new Map(extraPts.map((p) => [p.tsSec, p]));
        return {
          name: extraItem.n,
          color: colors[idx + 1]!,
          values: points.map((p) => byTs.get(p.tsSec)?.value ?? null),
          unusual: points.map((p) => byTs.get(p.tsSec)?.unusual ?? false),
        };
      }),
    );
    compareSeries.push(...extras);
  }

  const nowClass = isGapNow ? "is-none" : isFewNow ? "is-few" : "";
  const numClass = isGapNow || isFewNow ? "num-main" : "leaf";

  const pickerOptions = [...latestData.items]
    .filter((it) => it.id !== item!.id && !validCompareIds.includes(it.id))
    .sort((a, b) => a.n.localeCompare(b.n))
    .map((it) => `<option value="${esc(it.s)}">${esc(it.n)}</option>`)
    .join("");

  const cmpTags = validCompareIds
    .map((cid) => {
      const cItem = byId.get(cid);
      const cName = cItem?.n ?? cid;
      const cSlug = cItem?.s ?? cid;
      return `<span class="cmp-tag">${esc(cName)}<button type="button" data-rm-cmp="${esc(cSlug)}" aria-label="Remove ${esc(cName)}">×</button></span>`;
    })
    .join("");

  const topEl = document.getElementById("item-top");
  if (topEl) {
    topEl.innerHTML = `${iconHtml(item.id, item.n)}
      <div>
        <h1>${esc(item.n)}</h1>
        <div class="now ${nowClass}">
          <span class="${numClass}">${fmtNum(headPrice)}</span>
          ${iconHtml(ORB_IDS[finalUnit], ORB_NAMES[finalUnit])}
          <span class="code">${ORB_CODES[finalUnit]}</span>
          ${changeHtml(headChange, "small")}
        </div>
      </div>
      <div class="tools">
        <div class="seg orbs" role="group" aria-label="Priced in">
          ${(["ex", "div", "chaos"] as const).map((u) => `<button type="button" data-u="${u}" aria-pressed="${u === finalUnit}" title="${ORB_NAMES[u]}">${iconHtml(ORB_IDS[u], ORB_NAMES[u])}</button>`).join("")}
        </div>
        <div class="seg" role="group" aria-label="How long">
          ${SPANS.map(([k, label]) => `<button type="button" data-s="${k}" aria-pressed="${k === span}">${label}</button>`).join("")}
        </div>
        <button type="button" class="more-btn" id="more-btn" aria-expanded="${moreOpen}" aria-controls="more-panel">More</button>
        <div class="card more-panel${moreOpen ? " open" : ""}" id="more-panel">
          <label class="more-row${validCompareIds.length > 0 ? " is-disabled" : ""}">
            <span>Log scale</span>
            <input type="checkbox" id="opt-log"${showLog ? " checked" : ""}${validCompareIds.length > 0 ? " disabled" : ""} />
          </label>
          <div style="display:flex;flex-direction:column;gap:0.4rem">
            <span style="font-size:0.94rem;color:var(--soft)">Compare (up to 3 total)</span>
            <select class="cmp-select" id="cmp-add" aria-label="Add item to compare"${validCompareIds.length >= 2 ? " disabled" : ""}>
              <option value="">Add item…</option>
              ${pickerOptions}
            </select>
            ${cmpTags ? `<div class="cmp-tags">${cmpTags}</div>` : ""}
          </div>
        </div>
      </div>`;

    topEl.querySelectorAll<HTMLButtonElement>("[data-u]").forEach((btn) => {
      btn.addEventListener("click", () => {
        unit = btn.dataset["u"] as UnitKey;
        syncUrl();
        void draw();
      });
    });
    topEl.querySelectorAll<HTMLButtonElement>("[data-s]").forEach((btn) => {
      btn.addEventListener("click", () => {
        span = btn.dataset["s"] as SpanKey;
        syncUrl();
        void draw();
      });
    });
    topEl.querySelector("#more-btn")?.addEventListener("click", (e) => {
      e.stopPropagation();
      moreOpen = !moreOpen;
      topEl.querySelector("#more-panel")?.classList.toggle("open", moreOpen);
      (e.currentTarget as HTMLButtonElement).setAttribute("aria-expanded", String(moreOpen));
    });
    topEl.querySelector("#opt-log")?.addEventListener("change", (e) => {
      showLog = (e.target as HTMLInputElement).checked;
      syncUrl();
      void draw();
    });
    topEl.querySelector("#cmp-add")?.addEventListener("change", (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (!val || compareTokens.length >= 2 || compareTokens.includes(val)) return;
      compareTokens = [...compareTokens, val];
      syncUrl();
      void draw();
    });
    topEl.querySelectorAll<HTMLButtonElement>("[data-rm-cmp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rm = btn.dataset["rmCmp"];
        compareTokens = compareTokens.filter((c) => c !== rm);
        syncUrl();
        void draw();
      });
    });
  }

  // Optional legend strip when comparing.
  const chartSection = document.querySelector(".card.chart");
  let legend = chartSection?.querySelector(".chart-legend") as HTMLElement | null;
  if (compareSeries.length > 0 && chartSection) {
    if (!legend) {
      legend = document.createElement("div");
      legend.className = "chart-legend";
      chartSection.prepend(legend);
    }
    legend.innerHTML = compareSeries
      .map((s) => `<span><i style="background:${s.color}"></i>${esc(s.name)}</span>`)
      .join("");
  } else if (legend) {
    legend.remove();
  }

  const svg = document.getElementById("item-chart") as unknown as SVGSVGElement | null;
  const tip = document.getElementById("chart-tip");
  if (svg && tip) {
    renderPriceChart({
      svg,
      tip,
      itemName: item.n,
      unitLabel: ORB_NAMES[finalUnit],
      points,
      showLog: validCompareIds.length > 0 ? false : showLog,
      compare: compareSeries,
    });
  }

  const { lowest: lo, highest: hi } = computeRangeExtremes(points, headPrice, item.un === 1);
  const perHour = buildUnitsPerHour(mainSeries, latestData.hourId);

  const factsEl = document.getElementById("item-facts");
  if (factsEl) {
    factsEl.innerHTML = `<div class="card">Lowest ${pricedHtml(lo, finalUnit)}</div>
      <div class="card">Highest ${pricedHtml(hi, finalUnit)}</div>
      <div class="card">Traded per hour <b>${perHour.toLocaleString("en-US")}</b></div>`;
  }
}

async function init(): Promise<void> {
  initLook();
  renderFooter();
  renderHeader({
    league,
    latestHourId: null,
    forceLate: false,
    onLeague: (next) => {
      league = next;
      todayCache.clear();
      seriesCache.clear();
      anchorRates = null;
      syncUrl();
      void init();
    },
  });

  const topEl = document.getElementById("item-top");
  if (topEl) {
    topEl.innerHTML = `<div class="card state-card" style="width:100%">Loading item…</div>`;
  }

  try {
    latestData = await fetchLatest(league);
    renderHeader({
      league,
      latestHourId: latestData.hourId,
      forceLate: false,
      onLeague: (next) => {
        league = next;
        todayCache.clear();
        seriesCache.clear();
        anchorRates = null;
        syncUrl();
        void init();
      },
    });
    await draw();
  } catch (err) {
    if (topEl) {
      topEl.innerHTML = `<div class="card state-card" style="width:100%">Could not load item: ${esc(err instanceof Error ? err.message : "Unknown error")}</div>`;
    }
  }
}

document.addEventListener("click", (e) => {
  if (!moreOpen) return;
  const target = e.target as HTMLElement;
  if (target.closest("#more-panel") || target.closest("#more-btn")) return;
  moreOpen = false;
  document.getElementById("more-panel")?.classList.remove("open");
  document.getElementById("more-btn")?.setAttribute("aria-expanded", "false");
});

let resizeTimer: number | undefined;
addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    void draw();
  }, 120);
});

void init();
