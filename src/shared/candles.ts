export type Interval = "1h" | "4h" | "1d" | "1w";

export interface HourPoint {
  tsSec: number;
  value: number | null;
  volDiv: number;
  trust: 0 | 1 | 2;
  unusual: boolean;
}

export interface Candle {
  /** Start of the first hour in this candle. */
  tsSec: number;
  /** End of the last hour in this candle (exclusive). */
  endSec: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  volDiv: number;
  /** Hours in this candle that had a usable price. */
  hours: number;
  /** True when every priced hour had few trades. */
  thin: boolean;
  /** Set only on 1h candles whose one price was flagged unusual. */
  unusual: number | null;
}

/** Start of the candle an hour belongs to, in the visitor's own time zone. Weeks start on Monday. */
export function bucketKey(tsSec: number, interval: Interval): string {
  const d = new Date(tsSec * 1000);
  if (interval === "1h") return String(tsSec);
  if (interval === "1w") {
    const monday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 6) % 7));
    return `${monday.getFullYear()}-${monday.getMonth()}-${monday.getDate()}`;
  }
  const day = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  return interval === "1d" ? day : `${day}-${Math.floor(d.getHours() / 4)}`;
}

/**
 * Builds candles from hourly averages. The feed has one average per hour and no open or close, so a
 * candle opens at the last known average before it and closes at its own last average. High and low
 * are the extremes of those averages. Hours without trades and unusual prices never shape a candle.
 *
 * `points` must be hourly and in order, with empty hours present as null values.
 */
export function buildCandles(points: readonly HourPoint[], interval: Interval): Candle[] {
  const out: Candle[] = [];
  let key: string | null = null;
  let cur: Candle | null = null;
  let lastClose: number | null = null;

  for (const p of points) {
    const k = bucketKey(p.tsSec, interval);
    if (cur === null || k !== key) {
      cur = {
        tsSec: p.tsSec,
        endSec: p.tsSec + 3600,
        open: null,
        high: null,
        low: null,
        close: null,
        volDiv: 0,
        hours: 0,
        thin: true,
        unusual: null,
      };
      key = k;
      out.push(cur);
    }
    cur.endSec = p.tsSec + 3600;
    cur.volDiv += p.volDiv || 0;

    const v = p.value;
    if (v === null || !Number.isFinite(v) || v <= 0) continue;
    if (p.unusual) {
      if (interval === "1h") cur.unusual = v;
      continue;
    }
    if (cur.open === null) {
      const open: number = lastClose ?? v;
      cur.open = open;
      cur.high = Math.max(open, v);
      cur.low = Math.min(open, v);
    } else {
      cur.high = Math.max(cur.high!, v);
      cur.low = Math.min(cur.low!, v);
    }
    cur.close = v;
    cur.hours++;
    if (p.trust === 2) cur.thin = false;
    lastClose = v;
  }
  return out;
}

export interface SlotBounds {
  tsSec: number;
  endSec: number;
}

const STEP_SEC: Readonly<Record<Interval, number>> = {
  "1h": 3600,
  "4h": 14_400,
  "1d": 86_400,
  "1w": 604_800,
};

/** Time range of a candle slot, including empty future slots past `candles.length - 1`. */
export function slotBounds(candles: readonly Candle[], interval: Interval, index: number): SlotBounds {
  if (index < candles.length) {
    const c = candles[Math.max(0, index)]!;
    return { tsSec: c.tsSec, endSec: c.endSec };
  }
  const last = candles[candles.length - 1]!;
  const k = index - (candles.length - 1);
  if (interval === "1h") {
    const tsSec = last.tsSec + k * 3600;
    return { tsSec, endSec: tsSec + 3600 };
  }
  const d = new Date(last.tsSec * 1000);
  if (interval === "4h") {
    const baseHour = Math.floor(d.getHours() / 4) * 4;
    const tsSec = new Date(d.getFullYear(), d.getMonth(), d.getDate(), baseHour + k * 4, 0, 0, 0).getTime() / 1000;
    const endSec = new Date(d.getFullYear(), d.getMonth(), d.getDate(), baseHour + (k + 1) * 4, 0, 0, 0).getTime() / 1000;
    return { tsSec, endSec };
  }
  if (interval === "1d") {
    const tsSec = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, 0, 0, 0, 0).getTime() / 1000;
    const endSec = new Date(d.getFullYear(), d.getMonth(), d.getDate() + k + 1, 0, 0, 0, 0).getTime() / 1000;
    return { tsSec, endSec };
  }
  const monOffset = (d.getDay() + 6) % 7;
  const tsSec = new Date(d.getFullYear(), d.getMonth(), d.getDate() - monOffset + k * 7, 0, 0, 0, 0).getTime() / 1000;
  const endSec = new Date(d.getFullYear(), d.getMonth(), d.getDate() - monOffset + (k + 1) * 7, 0, 0, 0, 0).getTime() / 1000;
  return { tsSec, endSec };
}

/** Slot index for a timestamp, including empty future slots past `candles.length - 1`. */
export function slotIndexAt(candles: readonly Candle[], interval: Interval, tsSec: number): number {
  if (candles.length === 0) return -1;
  const n = candles.length;
  const last = candles[n - 1]!;
  if (tsSec <= last.tsSec) return candles.findLastIndex((c) => c.tsSec <= tsSec);
  const firstFuture = slotBounds(candles, interval, n).tsSec;
  if (tsSec < firstFuture) return n - 1;
  const stepSec = STEP_SEC[interval];
  let idx = n + Math.floor((tsSec - firstFuture) / stepSec);
  while (idx > n && slotBounds(candles, interval, idx).tsSec > tsSec) idx--;
  while (slotBounds(candles, interval, idx + 1).tsSec <= tsSec) idx++;
  return idx;
}

/** Round axis steps (1, 2, 2.5, 5 × 10ⁿ) inside [lo, hi], as close to `target` lines as possible. */
export function niceTicks(lo: number, hi: number, target: number): { ticks: number[]; decimals: number } {
  if (!(hi > lo) || target < 1) return { ticks: [lo], decimals: 2 };
  const raw = (hi - lo) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const miss = (m: number) => Math.abs(Math.log((m * mag) / raw));
  const mult = [1, 2, 2.5, 5, 10].reduce((best, m) => (miss(m) < miss(best) ? m : best));
  const step = mult * mag;
  let decimals = 0;
  while (decimals < 8 && Math.abs(step * 10 ** decimals - Math.round(step * 10 ** decimals)) > 1e-6) decimals++;
  const ticks: number[] = [];
  for (let i = Math.ceil(lo / step - 1e-9); i * step <= hi + step * 1e-9; i++) {
    ticks.push(Number((i * step).toFixed(decimals)));
  }
  return { ticks, decimals };
}
