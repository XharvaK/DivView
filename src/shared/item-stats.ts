export interface StatPoint {
  tsSec: number;
  labelShort: string;
  labelFull: string;
  value: number | null;
  volDiv: number;
  trust: 0 | 1 | 2;
  unusual: boolean;
}

export interface CurrentPointInput {
  tsSec: number;
  dayUtc: string;
  labelFull: string;
  value: number | null;
  isUnusual: boolean;
  isGap: boolean;
}

export function appendOrUpdateCurrentPoint(
  points: readonly StatPoint[],
  current: CurrentPointInput,
  isDailyView: boolean,
  lastDailyDayUtc: string | null,
): StatPoint[] {
  const validCurrent =
    current.value !== null &&
    Number.isFinite(current.value) &&
    current.value > 0 &&
    !current.isUnusual &&
    !current.isGap;

  if (!isDailyView || !validCurrent) {
    return [...points];
  }

  if (points.length > 0 && lastDailyDayUtc === current.dayUtc) {
    const out = points.slice(0, -1);
    const last = points[points.length - 1]!;
    out.push({
      ...last,
      tsSec: Math.max(last.tsSec, current.tsSec),
      labelShort: "Now",
      labelFull: current.labelFull,
      value: current.value,
      unusual: false,
    });
    return out;
  }

  return [
    ...points,
    {
      tsSec: current.tsSec,
      labelShort: "Now",
      labelFull: current.labelFull,
      value: current.value,
      volDiv: 0,
      trust: 2,
      unusual: false,
    },
  ];
}

export function computeRangeExtremes(
  points: ReadonlyArray<{ value: number | null; unusual: boolean }>,
  currentPrice: number | null,
  currentIsUnusual: boolean,
): { lowest: number | null; highest: number | null } {
  const vals: number[] = [];
  for (const p of points) {
    if (!p.unusual && p.value !== null && Number.isFinite(p.value) && p.value > 0) {
      vals.push(p.value);
    }
  }
  if (
    !currentIsUnusual &&
    currentPrice !== null &&
    Number.isFinite(currentPrice) &&
    currentPrice > 0
  ) {
    vals.push(currentPrice);
  }
  if (vals.length === 0) {
    return { lowest: null, highest: null };
  }
  return {
    lowest: Math.min(...vals),
    highest: Math.max(...vals),
  };
}
