import type { HourPoint } from "../shared/candles.ts";
import { PAIR_DIV_CHAOS_ID } from "../shared/types.ts";
import {
  FLAG_MULTI_MARKET,
  extractSeriesPoints,
  neededOrbRates,
  resolveChartMarket,
  type Anchor,
  type OrbRates,
} from "../shared/units.ts";
import { fetchHistoryMonth, fetchTodayCategory } from "./firestore-client.ts";
import { ORB_IDS, itemDocSlug } from "./format.ts";
import {
  CATEGORY_NAMES,
  LEAGUE_CONFIG,
  type CategoryName,
  type CompactItemLatest,
  type HourTuple,
  type LeagueKey,
  type UnitKey,
} from "./types.ts";

type Hours = Map<number, HourTuple>;

const HOUR = 3600;
const ANCHORS = ["d", "c", "e"] as const;

export interface SeriesResult {
  points: HourPoint[];
  source: Anchor;
  converted: boolean;
  label: string | null;
}

/** UTC months ("2026-12") from the newest one back, never before the league started. */
export function monthsBack(latestHourId: number, hours: number, firstMonth: string): string[] {
  const from = new Date((latestHourId - hours * HOUR) * 1000).toISOString().slice(0, 7);
  const stop = from > firstMonth ? from : firstMonth;
  const cursor = new Date(latestHourId * 1000);
  cursor.setUTCDate(1);
  const out: string[] = [];
  for (let m = cursor.toISOString().slice(0, 7); m >= stop; m = cursor.toISOString().slice(0, 7)) {
    out.push(m);
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return out;
}

/** Hourly history of one league, downloaded month by month and only once. */
export class SeriesStore {
  private readonly pending = new Map<string, Promise<unknown>>();
  readonly league: LeagueKey;
  readonly latestHourId: number;

  constructor(league: LeagueKey, latestHourId: number) {
    this.league = league;
    this.latestHourId = latestHourId;
  }

  private once<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.pending.get(key) as Promise<T> | undefined;
    if (hit) return hit;
    const p = load();
    this.pending.set(key, p);
    p.catch(() => this.pending.delete(key));
    return p;
  }

  private async hours(id: string, cat: CategoryName, months: readonly string[]): Promise<Hours> {
    const [today, ...history] = await Promise.all([
      this.once(`today:${cat}`, () => fetchTodayCategory(this.league, cat, this.latestHourId)),
      ...months.map((m) =>
        this.once(`${id}:${m}`, () => fetchHistoryMonth(this.league, itemDocSlug(id), m, this.latestHourId)),
      ),
    ]);
    const out: Hours = new Map();
    for (const doc of history) {
      for (const [h, tuple] of Object.entries(doc?.hours ?? {})) out.set(Number(h), tuple);
    }
    for (const [h, tuple] of Object.entries(today?.items[id] ?? {})) out.set(Number(h), tuple);
    return out;
  }

  /**
   * Single-market hourly series of an item in `unit`, or with `flip` the price of one `unit` in
   * items. Loads only the orb rate history needed for conversion (zero when drawn directly).
   */
  async series(
    item: CompactItemLatest,
    unit: UnitKey,
    flip: boolean,
    months: readonly string[],
  ): Promise<SeriesResult> {
    const isDiv = item.id === ORB_IDS.div;
    const isChaos = item.id === ORB_IDS.chaos;
    const isEx = item.id === ORB_IDS.ex;
    const isOrb = isDiv || isChaos || isEx;
    const directOrb = (isDiv && unit === "chaos") || (isChaos && unit === "div");
    const divExOrb = (isDiv && unit === "ex") || (isEx && unit === "div");
    const chaosExOrb = (isChaos && unit === "ex") || (isEx && unit === "chaos");
    const cat = CATEGORY_NAMES[item.cat] ?? "currency";
    const resolved = resolveChartMarket(item, unit);

    const need = new Set<keyof OrbRates>();
    if (isOrb) {
      if (unit !== "ex" && !directOrb) {
        need.add("divEx");
        need.add("chaosEx");
        need.add("divC");
      }
    } else if (item.dm === undefined) {
      if (unit !== "ex") {
        need.add("divEx");
        need.add("chaosEx");
        need.add("divC");
      }
    } else {
      for (const k of neededOrbRates(resolved.source, unit)) need.add(k);
    }

    const load = (wanted: boolean, id: string): Promise<Hours> | null =>
      wanted ? this.hours(id, "currency", months) : null;

    const mainPromise = this.hours(directOrb ? PAIR_DIV_CHAOS_ID : item.id, directOrb ? "currency" : cat, months);
    const exaltedPromise = load(divExOrb || chaosExOrb, ORB_IDS.ex);
    const divExPromise = load(need.has("divEx"), ORB_IDS.div);
    const chaosExPromise = load(need.has("chaosEx"), ORB_IDS.chaos);
    const divCPromise = load(need.has("divC"), PAIR_DIV_CHAOS_ID);

    let [main, divExHours, chaosExHours, divCHours, exalted] = await Promise.all([
      mainPromise,
      divExPromise,
      chaosExPromise,
      divCPromise,
      exaltedPromise,
    ]);
    if (main.size === 0) {
      return { points: [], source: resolved.source, converted: resolved.converted, label: resolved.label };
    }

    // If mixed old 6-tuples exist for the drawn non-Exalted market, load orb rates to convert them from Exalted.
    if (!isOrb && item.dm !== undefined && unit !== "ex") {
      let hasOldSameMarket = false;
      for (const t of main.values()) {
        const isMulti = (t[5] & FLAG_MULTI_MARKET) !== 0 || t.length > 6;
        if (!isMulti && ANCHORS[t[4]] === resolved.source) {
          hasOldSameMarket = true;
          break;
        }
      }
      if (hasOldSameMarket) {
        const [d, c, dc] = await Promise.all([
          divExHours ?? this.hours(ORB_IDS.div, "currency", months),
          chaosExHours ?? this.hours(ORB_IDS.chaos, "currency", months),
          divCHours ?? this.hours(PAIR_DIV_CHAOS_ID, "currency", months),
        ]);
        divExHours = d;
        chaosExHours = c;
        divCHours = dc;
      }
    }

    return extractSeriesPoints({
      item,
      unit,
      flip,
      latestHourId: this.latestHourId,
      hours: main,
      orbHours: {
        ...(divExHours ? { divEx: divExHours } : {}),
        ...(chaosExHours ? { chaosEx: chaosExHours } : {}),
        ...(divCHours ? { divC: divCHours } : {}),
        ...(exalted ? { exalted } : {}),
      },
    });
  }

  async points(item: CompactItemLatest, unit: UnitKey, flip: boolean, months: readonly string[]): Promise<HourPoint[]> {
    return (await this.series(item, unit, flip, months)).points;
  }

  /** Months that exist but are not in `months` yet, newest first. */
  olderMonths(months: readonly string[]): string[] {
    return monthsBack(this.latestHourId, 24 * 3660, LEAGUE_CONFIG[this.league].firstMonth).filter(
      (m) => !months.includes(m),
    );
  }
}
