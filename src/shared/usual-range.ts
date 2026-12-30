import type { Candle, HourPoint, Interval } from "./candles.ts";

export const USUAL_WINDOW_HOURS = 24;
export const USUAL_MIN_HOURS = 18;
export const USUAL_SIGMA = 2;
export const USUAL_FLOOR_RATIO = 0.01;

export interface BandPoint {
  low: number;
  mean: number;
  high: number;
}

function isUsable(p: HourPoint): p is HourPoint & { value: number } {
  return p.value !== null && Number.isFinite(p.value) && p.value > 0 && !p.unusual;
}

/**
 * Computes the trailing 24-clock-hour mean ± 2 population standard deviations for each timestamp in
 * `points`. Gaps and unusual prices are ignored. Requires at least 18 usable hours in the window;
 * lower edge is floored at 1% of the mean so logarithmic scaling stays defined.
 */
export function hourlyUsualRange(points: readonly HourPoint[]): Map<number, BandPoint | null> {
  const out = new Map<number, BandPoint | null>();
  if (points.length === 0) return out;

  const usable = points.filter(isUsable).sort((a, b) => a.tsSec - b.tsSec);
  const targets = [...new Set(points.map((p) => p.tsSec))].sort((a, b) => a - b);
  const spanSec = (USUAL_WINDOW_HOURS - 1) * 3600;

  let lo = 0;
  let hi = 0;
  for (const t of targets) {
    const start = t - spanSec;
    while (hi < usable.length && usable[hi]!.tsSec <= t) hi++;
    while (lo < hi && usable[lo]!.tsSec < start) lo++;

    const n = hi - lo;
    if (n < USUAL_MIN_HOURS) {
      out.set(t, null);
      continue;
    }

    let sum = 0;
    for (let i = lo; i < hi; i++) sum += usable[i]!.value;
    const mean = sum / n;

    let sq = 0;
    for (let i = lo; i < hi; i++) {
      const d = usable[i]!.value - mean;
      sq += d * d;
    }
    const sd = Math.sqrt(sq / n);
    out.set(t, {
      low: Math.max(mean * USUAL_FLOOR_RATIO, mean - USUAL_SIGMA * sd),
      mean,
      high: mean + USUAL_SIGMA * sd,
    });
  }

  return out;
}

/**
 * Maps hourly usual-range bands onto candles. Supported for 1H (the candle's hour) and 4H (the
 * candle's last hour, including partial newest candles). Returns null for D and W.
 */
export function candleUsualRange(
  points: readonly HourPoint[],
  candles: readonly Candle[],
  interval: Interval,
): Array<BandPoint | null> | null {
  if (interval !== "1h" && interval !== "4h") return null;
  const byHour = hourlyUsualRange(points);
  return candles.map((c) => byHour.get(c.endSec - 3600) ?? null);
}
