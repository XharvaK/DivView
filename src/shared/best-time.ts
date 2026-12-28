import type { HourPoint } from "./candles.ts";

/** Hours of history the function looks at. Older days say little about how people play now. */
export const BEST_TIME_HOURS = 35 * 24;
/** Length of the cheap and the dear part of the day. */
export const WINDOW_HOURS = 3;

/** A day counts half as much as one that is this many days newer. */
const HALF_LIFE_DAYS = 7;
/** Days needed to learn from before the first guess is checked. */
const MIN_LEARN_DAYS = 4;
/** The guesses for the newest days decide whether the pattern still holds. */
const MAX_CHECK_DAYS = 14;
const MIN_CHECK_DAYS = 7;
const MIN_GAP_PCT = 2;
/** Prices are carried over gaps this short. */
const MAX_FILL_HOURS = 3;

export interface BestTime {
  /** Start of the next or current cheap and dear part of the day, in Unix seconds. */
  lowSec: number;
  highSec: number;
  /** How much more it typically cost in the dear part, on the days the guess was checked. */
  gapPct: number;
  /** On `held` of the last `days` days the guess was right. */
  held: number;
  days: number;
}

interface Pattern {
  low: number;
  high: number;
}

/**
 * When an item is usually cheapest and dearest during the day, or null when no time of day is
 * reliably better.
 *
 * It learns again with every new hour, and newer days count more, so it follows the players when
 * their habits change. To find out whether a pattern is real, it goes back day by day, guesses each
 * day from the days before it only, and looks at what the price then did. A pattern that stops
 * working fails that check and disappears.
 *
 * `points` must be hourly and in order, with empty hours present as null values.
 */
export function bestTime(points: readonly HourPoint[], nowSec: number): BestTime | null {
  const last = points.at(-1);
  if (!last) return null;
  const used = points.slice(-BEST_TIME_HOURS);
  const start = used[0]!.tsSec / 3600;
  const logs = filledLogs(used);
  const rest = logs.map((_, i) => awayFromDay(logs, i));

  const gaps: number[] = [];
  for (let day = 0; day < MAX_CHECK_DAYS; day++) {
    const from = logs.length - 24 * (day + 1);
    const guess = learn(rest, start, from);
    if (!guess) continue;
    const low = windowMean(logs, start, from, guess.low);
    const high = windowMean(logs, start, from, guess.high);
    if (low !== null && high !== null) gaps.push(high - low);
  }
  const held = gaps.filter((g) => g > 0).length;
  const gapPct = (Math.exp(median(gaps)) - 1) * 100;
  if (gaps.length < MIN_CHECK_DAYS || gapPct < MIN_GAP_PCT || !beatsChance(held, gaps.length)) return null;

  const now = learn(rest, start, logs.length);
  if (!now) return null;
  return {
    lowSec: nextStart(now.low, nowSec),
    highSec: nextStart(now.high, nowSec),
    gapPct,
    held,
    days: gaps.length,
  };
}

/** True while `nowSec` is inside the window that starts at `startSec`. */
export function isInWindow(startSec: number, nowSec: number): boolean {
  return nowSec >= startSec && nowSec < startSec + WINDOW_HOURS * 3600;
}

/** Logarithms, so that a swing means the same at every price and when the pair is turned around. */
function filledLogs(points: readonly HourPoint[]): Array<number | null> {
  let known: number | null = null;
  let age = 0;
  return points.map((p) => {
    if (p.value !== null && p.value > 0 && Number.isFinite(p.value) && !p.unusual) {
      known = Math.log(p.value);
      age = 0;
    } else {
      age++;
    }
    return age <= MAX_FILL_HOURS ? known : null;
  });
}

/**
 * How far an hour is from the 24 hours around it. Comparing with both sides takes out the trend: a
 * price that rises all week would otherwise look cheap every morning.
 */
function awayFromDay(logs: ReadonlyArray<number | null>, i: number): number | null {
  const here = logs[i];
  if (here == null || i < 12 || i + 12 >= logs.length) return null;
  let sum = 0;
  for (let k = -12; k <= 12; k++) {
    const v = logs[i + k];
    if (v == null) return null;
    sum += Math.abs(k) === 12 ? v / 2 : v;
  }
  return here - sum / 24;
}

/** The cheapest and dearest part of the day, from hours whose surroundings end before `end`. */
function learn(rest: ReadonlyArray<number | null>, start: number, end: number): Pattern | null {
  const sum = new Array<number>(24).fill(0);
  const weight = new Array<number>(24).fill(0);
  const seen = new Array<number>(24).fill(0);
  for (let i = 0; i < end - 12; i++) {
    const r = rest[i];
    if (r == null) continue;
    const hour = (start + i) % 24;
    const w = 0.5 ** ((end - i) / 24 / HALF_LIFE_DAYS);
    sum[hour]! += r * w;
    weight[hour]! += w;
    seen[hour]!++;
  }
  if (seen.some((n) => n < MIN_LEARN_DAYS)) return null;
  const mean = sum.map((s, h) => s / weight[h]!);
  const parts = mean.map((_, h) => {
    let total = 0;
    for (let k = 0; k < WINDOW_HOURS; k++) total += mean[(h + k) % 24]!;
    return total;
  });
  return { low: parts.indexOf(Math.min(...parts)), high: parts.indexOf(Math.max(...parts)) };
}

/** Average inside the 24 hours that begin at index `from`, over the window that starts at `hour`. */
function windowMean(logs: ReadonlyArray<number | null>, start: number, from: number, hour: number): number | null {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(0, from); i < from + 24; i++) {
    if ((((start + i) % 24) - hour + 24) % 24 >= WINDOW_HOURS) continue;
    const v = logs[i];
    if (v == null) continue;
    sum += v;
    n++;
  }
  return n === WINDOW_HOURS ? sum / n : null;
}

/** Whether `held` of `days` is clearly more than a coin would get (lower Wilson bound above one half). */
function beatsChance(held: number, days: number): boolean {
  const z = 2;
  const p = held / days;
  const low =
    (p + (z * z) / (2 * days) - z * Math.sqrt((p * (1 - p)) / days + (z * z) / (4 * days * days))) /
    (1 + (z * z) / days);
  return low > 0.5;
}

/** Start of the window that is running now or comes next. */
function nextStart(hour: number, nowSec: number): number {
  const first = Math.floor(nowSec / 86_400) * 86_400 + hour * 3600;
  const candidates = [first - 86_400, first, first + 86_400];
  return candidates.find((s) => s + WINDOW_HOURS * 3600 > nowSec)!;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}
