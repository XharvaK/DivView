import "./styles.css";
import { renderPriceChart, type ChartPoint, type CompareSeries } from "./chart.ts";
import { fetchDaily, fetchHistoryMonth, fetchLatest, fetchTodayCategory } from "./firestore-client.ts";
import {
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
let itemId: string = params.get("id") || DEFAULT_ITEM_ID;
let unit: UnitKey | null = parseUnit(params.get("unit"));
let span: SpanKey = parseSpan(params.get("span"));
let showLog = params.get("log") === "1";
let compareIds: string[] = (params.get("cmp") || "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, 2);

let latestData: LatestDocPayload | null = null;
const todayCache = new Map<CategoryName, Promise<Record<string, Record<string, HourTuple>>>>();
const seriesCache = new Map<string, Promise<RawSeriesData>>();
let anchorRates: { divEx: RawSeriesData; chaosEx: RawSeriesData } | null = null;
let moreOpen = false;

function parseUnit(raw: string | null): UnitKey | null {
  return raw === "ex" || raw === "div" || raw === "chaos" ? raw : null;
}

function parseSpan(raw: string | null): SpanKey {
  if (raw === "24" || raw === "48" || raw === "168" || raw === "720" || raw === "league") return raw;
  return "48";
}

function syncUrl(): void {
  const q = new URLSearchParams();
  if (league !== "sc") q.set("league", league);
  q.set("id", itemId);
  if (unit) q.set("unit", unit);
  if (span !== "48") q.set("span", span);
  if (showLog) q.set("log", "1");
  if (compareIds.length > 0) q.set("cmp", compareIds.join(","));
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

async function loadItemSeries(item: CompactItemLatest, latestHourId: number): Promise<RawSeriesData> {
  const key = `${league}:${item.id}:${span}`;
  const cached = seriesCache.get(key);
  if (cached) return cached;

  const task = (async (): Promise<RawSeriesData> => {
    const hours = new Map<number, HourTuple>();
    const days = new Map<string, DailyTuple>();
    const slug = itemDocSlug(item.id);
    const catName = CATEGORY_NAMES[item.cat] ?? "currency";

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
    const todayHours = todayItems[item.id];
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
): ChartPoint[] {
  if (span === "league") {
    const keys = [...data.days.keys()].sort();
    return keys.map((dayUtc) => {
      const tuple = data.days.get(dayUtc)!;
      return {
        tsSec: Math.floor(Date.parse(`${dayUtc}T12:00:00Z`) / 1000),
        labelShort: shortDayLabel(dayUtc),
        labelFull: shortDayLabel(dayUtc),
        value: convertExToUnit(tuple[1], targetUnit, dayUtc, true),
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
      value: convertExToUnit(pEx, targetUnit, h, false),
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

async function draw(): Promise<void> {
  if (!latestData) return;
  const byId = new Map(latestData.items.map((it) => [it.id, it]));
  let item = byId.get(itemId);
  if (!item) {
    item =
      byId.get(DEFAULT_ITEM_ID) ??
      latestData.items.find((it) => it.t === "s" && it.id !== ORB_IDS.ex && it.id !== ORB_IDS.div && it.id !== ORB_IDS.chaos) ??
      latestData.items[0];
    if (!item) return;
    itemId = item.id;
  }
  const activeUnit: UnitKey = unit ?? unitOfItem(item);
  if (item.id === ORB_IDS.div && activeUnit === "div") unit = "ex";
  if (item.id === ORB_IDS.chaos && activeUnit === "chaos") unit = "ex";
  const finalUnit: UnitKey = unit ?? unitOfItem(item);

  document.title = `${item.n} · DivView`;
  renderItemNote(item);

  const mainSeries = await loadItemSeries(item, latestData.hourId);
  const points = buildPoints(mainSeries, finalUnit, latestData.hourId);

  const compareSeries: CompareSeries[] = [];
  const validCompareIds = compareIds.filter((cid) => cid !== item!.id && byId.has(cid));
  compareIds = validCompareIds;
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

  const isGapNow = item.t === "g";
  const isFewNow = item.t === "t";
  const headPrice =
    finalUnit === "div" ? item.pDiv : finalUnit === "chaos" ? item.pC : item.pEx;
  const nowClass = isGapNow ? "is-none" : isFewNow ? "is-few" : "";
  const numClass = isGapNow || isFewNow ? "num-main" : "leaf";

  const pickerOptions = [...latestData.items]
    .filter((it) => it.id !== item!.id && !validCompareIds.includes(it.id))
    .sort((a, b) => a.n.localeCompare(b.n))
    .map((it) => `<option value="${esc(it.id)}">${esc(it.n)}</option>`)
    .join("");

  const cmpTags = validCompareIds
    .map((cid) => {
      const cName = byId.get(cid)?.n ?? cid;
      return `<span class="cmp-tag">${esc(cName)}<button type="button" data-rm-cmp="${esc(cid)}" aria-label="Remove ${esc(cName)}">×</button></span>`;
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
          ${changeHtml(isGapNow ? null : item.c24, "small")}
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
          <label class="more-row is-disabled" title="Hourly high and low are not stored in the compact history yet.">
            <span>High &amp; low</span>
            <span class="more-hint">not stored yet</span>
            <input type="checkbox" disabled />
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
      if (!val || compareIds.length >= 2 || compareIds.includes(val)) return;
      compareIds = [...compareIds, val];
      syncUrl();
      void draw();
    });
    topEl.querySelectorAll<HTMLButtonElement>("[data-rm-cmp]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const rm = btn.dataset["rmCmp"];
        compareIds = compareIds.filter((c) => c !== rm);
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

  const normalVals = points
    .filter((p) => !p.unusual && p.value !== null && Number.isFinite(p.value))
    .map((p) => p.value!);
  const lo = normalVals.length > 0 ? Math.min(...normalVals) : null;
  const hi = normalVals.length > 0 ? Math.max(...normalVals) : null;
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
    const byId = new Map(latestData.items.map((it) => [it.id, it]));
    const divItem = byId.get(ORB_IDS.div);
    const chaosItem = byId.get(ORB_IDS.chaos);
    if (divItem && chaosItem) {
      const [divEx, chaosEx] = await Promise.all([
        loadItemSeries(divItem, latestData.hourId),
        loadItemSeries(chaosItem, latestData.hourId),
      ]);
      anchorRates = { divEx, chaosEx };
    }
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
