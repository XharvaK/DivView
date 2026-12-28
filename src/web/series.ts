import type { HourPoint } from "../shared/candles.ts";
import { PAIR_DIV_CHAOS_ID } from "../shared/types.ts";
import { fromExalted, type OrbRates } from "../shared/units.ts";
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
   * Hourly prices of an item in `unit`, or with `flip` the price of one `unit` in items.
   * Divine against Chaos comes from their own market. Everything else is stored in Exalted and
   * converted with the rates of the same hour, or the last known ones when an orb had no trades.
   */
  async points(item: CompactItemLatest, unit: UnitKey, flip: boolean, months: readonly string[]): Promise<HourPoint[]> {
    const isDiv = item.id === ORB_IDS.div;
    const isChaos = item.id === ORB_IDS.chaos;
    const direct = (isDiv && unit === "chaos") || (isChaos && unit === "div");
    const cat = CATEGORY_NAMES[item.cat] ?? "currency";
    const divEx = (isDiv && unit === "ex") || (item.id === ORB_IDS.ex && unit === "div");
    const chaosEx = (isChaos && unit === "ex") || (item.id === ORB_IDS.ex && unit === "chaos");

    const isOrb = isDiv || isChaos || item.id === ORB_IDS.ex;
    const convert = unit !== "ex" && !direct;

    const load = (wanted: boolean, id: string): Promise<Hours> | null =>
      wanted ? this.hours(id, "currency", months) : null;
    const [main, divExHours, chaosExHours, divCHours, exalted] = await Promise.all([
      this.hours(direct ? PAIR_DIV_CHAOS_ID : item.id, direct ? "currency" : cat, months),
      load(convert, ORB_IDS.div),
      load(convert, ORB_IDS.chaos),
      load(convert, PAIR_DIV_CHAOS_ID),
      load(divEx || chaosEx, ORB_IDS.ex),
    ]);
    if (main.size === 0) return [];

    const out: HourPoint[] = [];
    const rates: OrbRates = { divEx: null, chaosEx: null, divC: null };
    for (let h = Math.min(...main.keys()); h <= this.latestHourId; h += HOUR) {
      const tuple = main.get(h);
      rates.divEx = divExHours?.get(h)?.[0] ?? rates.divEx;
      rates.chaosEx = chaosExHours?.get(h)?.[0] ?? rates.chaosEx;
      rates.divC = divCHours?.get(h)?.[0] ?? rates.divC;
      let value = tuple?.[0] ?? null;
      if (value !== null && direct) value = isDiv ? value : 1 / value;
      else if (value !== null) value = fromExalted(value, isOrb ? "e" : ANCHORS[tuple![4]], unit, rates);
      if (value !== null && flip) value = 1 / value;

      // An orb's own volume belongs to its busiest market, which is Divine against Chaos. The Exalted
      // side says which market it measured, so it is used for the two Exalted pairs.
      let volDiv = tuple?.[1] ?? 0;
      if (exalted) {
        const ex = exalted.get(h);
        volDiv = ex && ex[4] === (divEx ? 0 : 1) ? ex[1] : 0;
      }
      out.push({
        tsSec: h,
        value,
        volDiv,
        trust: tuple?.[3] ?? 0,
        unusual: tuple ? (tuple[5] & 1) !== 0 : false,
      });
    }
    // Volume known for only a few of the hours would read as "nobody traded" in all the others.
    if (exalted && out.filter((p) => p.volDiv > 0).length < out.filter((p) => p.value !== null).length / 2) {
      for (const p of out) p.volDiv = 0;
    }
    return out;
  }

  /** Months that exist but are not in `months` yet, newest first. */
  olderMonths(months: readonly string[]): string[] {
    return monthsBack(this.latestHourId, 24 * 3660, LEAGUE_CONFIG[this.league].firstMonth).filter(
      (m) => !months.includes(m),
    );
  }
}
