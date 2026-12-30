import type { HourPoint } from "./candles.ts";
import { ANCHOR_IDS, type MarketKey } from "./types.ts";

export type Unit = "ex" | "div" | "chaos";

export const FLAG_UNUSUAL = 1;
export const FLAG_SHIFTED = 2;
export const FLAG_UNUSUAL_D = 4;
export const FLAG_UNUSUAL_C = 8;
export const FLAG_UNUSUAL_E = 16;
export const FLAG_MULTI_MARKET = 32;

/**
 * Compact hourly tuple. Positions 0..5 stay fixed forever:
 * [priceEx, volDiv, units, trustCode(0=gap,1=thin,2=solid), anc(0=d,1=c,2=e), flags]
 * When FLAG_MULTI_MARKET (32) is set (or length > 6), positions 6..11 hold direct prices and
 * Divine-equivalent volumes for all three markets: [pD, vD, pC, vC, pE, vE] (trailing nulls trimmed).
 */
export type HourTuple = [number | null, number, number, 0 | 1 | 2, 0 | 1 | 2, number, ...(number | null)[]];

/** [directPrice, c24, volDiv, trustCode(0=gap,1=thin,2=solid), flags?(1=unusual), ageHours?] */
export type LatestMarketTuple = [number | null, number | null, number, 0 | 1 | 2, number?, number?];

interface AnchorQuote {
  p: number | null;
  c24: number | null;
  vDiv: number;
}

export interface AnchorQuotes {
  divEx: AnchorQuote;
  chaosEx: AnchorQuote;
  divC: AnchorQuote;
}

export interface PricedItem {
  id: string;
  pEx: number | null;
  pDiv: number | null;
  pC: number | null;
  c24: number | null;
  anc: Anchor;
  dm?: number;
  m?: ReadonlyArray<LatestMarketTuple | null>;
  vDiv?: number;
  t?: "s" | "t" | "g";
  un?: 1;
  age?: number;
}

/** The orb an item was traded against: Divine, Chaos or Exalted. */
export type Anchor = MarketKey;

export const UNIT_TO_KEY: Readonly<Record<Unit, MarketKey>> = {
  div: "d",
  chaos: "c",
  ex: "e",
};

export const KEY_TO_UNIT: Readonly<Record<MarketKey, Unit>> = {
  d: "div",
  c: "chaos",
  e: "ex",
};

export const MARKET_BITS: Readonly<Record<MarketKey, number>> = {
  d: 1,
  c: 2,
  e: 4,
};

export const MARKET_INDEX: Readonly<Record<MarketKey, 0 | 1 | 2>> = {
  d: 0,
  c: 1,
  e: 2,
};

export const MARKET_NAMES: Readonly<Record<MarketKey, string>> = {
  d: "Divine",
  c: "Chaos",
  e: "Exalted",
};

const ANCHOR_ORDER: readonly Anchor[] = ["d", "c", "e"];

/** Rates of one moment. */
export interface OrbRates {
  divEx: number | null;
  chaosEx: number | null;
  divC: number | null;
}

const over = (n: number | null, by: number | null): number | null =>
  n !== null && by !== null && by > 0 && Number.isFinite(n) && Number.isFinite(by) ? n / by : null;
const mul = (n: number | null, by: number | null): number | null =>
  n !== null && by !== null && by > 0 && Number.isFinite(n) && Number.isFinite(by) ? n * by : null;
const inv = (n: number | null): number | null =>
  n !== null && Number.isFinite(n) && n > 0 ? 1 / n : null;

export function isOrbId(id: string): boolean {
  return id === ANCHOR_IDS.DIVINE || id === ANCHOR_IDS.CHAOS || id === ANCHOR_IDS.EXALTED;
}

/**
 * Turns a stored Exalted price into `unit` along the way it was traded. An item bought with Chaos goes
 * Chaos to Divine directly. Going through Exalted instead would add the gap between the three orb
 * markets, which can be 10%.
 */
export function fromExalted(pEx: number, anc: Anchor, unit: Unit, r: OrbRates): number | null {
  if (unit === "ex") return pEx;
  if (unit === "div") return anc === "c" ? over(over(pEx, r.chaosEx), r.divC) : over(pEx, r.divEx);
  if (anc !== "d") return over(pEx, r.chaosEx);
  const inDiv = over(pEx, r.divEx);
  return inDiv !== null && r.divC !== null ? inDiv * r.divC : null;
}

/**
 * Converts a direct price paid in `source` into `target` using the single matching orb pair.
 * Returns `price` untouched when source and target are the same currency.
 */
export function convertDirectPrice(
  price: number | null,
  source: Anchor,
  target: Unit,
  r: OrbRates,
): number | null {
  if (price === null || !Number.isFinite(price) || price <= 0) return null;
  if (KEY_TO_UNIT[source] === target) return price;
  if (source === "e") return target === "div" ? over(price, r.divEx) : over(price, r.chaosEx);
  if (source === "d") return target === "ex" ? mul(price, r.divEx) : mul(price, r.divC);
  return target === "ex" ? mul(price, r.chaosEx) : over(price, r.divC);
}

/** Which orb rate history key is needed to convert from `source` to `target`. */
export function neededOrbRates(source: Anchor, target: Unit): Array<keyof OrbRates> {
  if (KEY_TO_UNIT[source] === target) return [];
  if ((source === "d" && target === "ex") || (source === "e" && target === "div")) return ["divEx"];
  if ((source === "c" && target === "ex") || (source === "e" && target === "chaos")) return ["chaosEx"];
  return ["divC"];
}

/** Converts a same-market 24h percentage change in `source` into `target`. */
export function convertChange(
  c24Source: number | null,
  source: Anchor,
  target: Unit,
  anchors: AnchorQuotes,
): number | null {
  if (c24Source === null || !Number.isFinite(c24Source) || c24Source <= -100) return null;
  if (KEY_TO_UNIT[source] === target) return c24Source;
  const growth = (q: AnchorQuote): number | null =>
    q.c24 === null || !Number.isFinite(q.c24) || q.c24 <= -100 ? null : 1 + q.c24 / 100;
  const ratio = convertDirectPrice(1 + c24Source / 100, source, target, {
    divEx: growth(anchors.divEx),
    chaosEx: growth(anchors.chaosEx),
    divC: growth(anchors.divC),
  });
  return ratio === null ? null : (ratio - 1) * 100;
}

/** The change seen from the other side: if A doubles in B, B halves in A. */
export function invertChange(pct: number | null): number | null {
  if (pct === null || !Number.isFinite(pct) || pct <= -100) return null;
  return (100 / (100 + pct) - 1) * 100;
}

export interface DirectMarketQuote {
  unit: Unit;
  key: MarketKey;
  direct: boolean;
  price: number | null;
  c24: number | null;
  volDiv: number;
  trust: "s" | "t" | "g";
  unusual: boolean;
  age?: number;
}

export interface MarketViewResult {
  source: Anchor;
  converted: boolean;
  price: number | null;
  c24: number | null;
  volDiv: number;
  trust: "s" | "t" | "g";
  unusual: boolean;
  age?: number;
  label: string | null;
  directMarkets: Record<Unit, DirectMarketQuote | null>;
}

function emptyDirectMarkets(): Record<Unit, DirectMarketQuote | null> {
  return { ex: null, div: null, chaos: null };
}

function unpackMarketTuple(
  tuple: LatestMarketTuple | null | undefined,
  key: MarketKey,
  direct: boolean,
): DirectMarketQuote | null {
  if (!tuple) return null;
  const [price, c24, volDiv, trustCode, flags = 0, age] = tuple;
  return {
    unit: KEY_TO_UNIT[key],
    key,
    direct,
    price,
    c24,
    volDiv,
    trust: trustCode === 2 ? "s" : trustCode === 1 ? "t" : "g",
    unusual: (flags & 1) !== 0,
    ...(age !== undefined ? { age } : {}),
  };
}

function legacyPriceIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  if (item.id === ANCHOR_IDS.DIVINE && unit === "chaos") return anchors.divC.p ?? item.pC;
  if (item.id === ANCHOR_IDS.CHAOS && unit === "div") return inv(anchors.divC.p) ?? item.pDiv;
  return unit === "div" ? item.pDiv : unit === "chaos" ? item.pC : item.pEx;
}

function legacyChangeIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  if (item.id === ANCHOR_IDS.DIVINE && unit === "chaos") return anchors.divC.c24;
  if (item.id === ANCHOR_IDS.CHAOS && unit === "div") return invertChange(anchors.divC.c24);
  if (item.c24 === null || !Number.isFinite(item.c24)) return null;
  const growth = (q: AnchorQuote): number | null => (q.c24 === null || q.c24 <= -100 ? null : 1 + q.c24 / 100);
  const now = fromExalted(1 + item.c24 / 100, isOrbId(item.id) ? "e" : item.anc, unit, {
    divEx: growth(anchors.divEx),
    chaosEx: growth(anchors.chaosEx),
    divC: growth(anchors.divC),
  });
  return now === null ? null : (now - 1) * 100;
}

/** Resolves which single market represents `item` in `unit`, along with all three direct prices. */
export function marketView(item: PricedItem, unit: Unit, anchors: AnchorQuotes): MarketViewResult {
  const directMarkets = emptyDirectMarkets();

  // Rule 6: the three orbs against each other keep their direct pair markets.
  if (isOrbId(item.id)) {
    const source: Anchor = UNIT_TO_KEY[unit];
    const p = legacyPriceIn(item, unit, anchors);
    const c24 = item.t === "g" ? null : legacyChangeIn(item, unit, anchors);
    return {
      source,
      converted: false,
      price: p,
      c24,
      volDiv: item.vDiv ?? 0,
      trust: item.t ?? "s",
      unusual: item.un === 1,
      ...(item.age !== undefined ? { age: item.age } : {}),
      label: null,
      directMarkets,
    };
  }

  // Legacy latest doc (before multi-market fields were added).
  if (item.dm === undefined || item.m === undefined) {
    return {
      source: item.anc,
      converted: false,
      price: legacyPriceIn(item, unit, anchors),
      c24: item.t === "g" ? null : legacyChangeIn(item, unit, anchors),
      volDiv: item.vDiv ?? 0,
      trust: item.t ?? "s",
      unusual: item.un === 1,
      ...(item.age !== undefined ? { age: item.age } : {}),
      label: null,
      directMarkets,
    };
  }

  for (const k of ANCHOR_ORDER) {
    const q = unpackMarketTuple(item.m[MARKET_INDEX[k]], k, (item.dm & MARKET_BITS[k]) !== 0);
    directMarkets[KEY_TO_UNIT[k]] = q;
  }

  const wantedKey = UNIT_TO_KEY[unit];
  const isDirect = (item.dm & MARKET_BITS[wantedKey]) !== 0;
  const source: Anchor = isDirect ? wantedKey : item.anc;
  const converted = KEY_TO_UNIT[source] !== unit;
  const quote = directMarkets[KEY_TO_UNIT[source]];
  const label = converted ? `Paid with ${MARKET_NAMES[source]}, shown in ${MARKET_NAMES[wantedKey]}` : null;

  if (!quote) {
    return {
      source,
      converted,
      price: null,
      c24: null,
      volDiv: 0,
      trust: "g",
      unusual: false,
      label,
      directMarkets,
    };
  }

  const rates: OrbRates = {
    divEx: anchors.divEx.p,
    chaosEx: anchors.chaosEx.p,
    divC: anchors.divC.p,
  };
  const price =
    quote.price === null ? null : converted ? convertDirectPrice(quote.price, source, unit, rates) : quote.price;
  const c24 = quote.trust === "g" ? null : convertChange(quote.c24, source, unit, anchors);

  return {
    source,
    converted,
    price,
    c24,
    volDiv: quote.volDiv,
    trust: quote.trust,
    unusual: quote.unusual,
    ...(quote.age !== undefined ? { age: quote.age } : {}),
    label,
    directMarkets,
  };
}

/** Price of one item in `unit`. Uses the single market chosen by `marketView`. */
export function priceIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  return marketView(item, unit, anchors).price;
}

/** 24h change of an item measured in `unit`, strictly from one market. */
export function changeIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  return marketView(item, unit, anchors).c24;
}

/**
 * Brings the price actually shown on the list (Divine when worth >= 1 Divine, Exalted otherwise)
 * back into Exalted using the current Divine rate, so sorting matches the visible column order.
 */
export function sortPriceInEx(item: PricedItem, anchors: AnchorQuotes): number | null {
  const u: Unit = item.id === ANCHOR_IDS.DIVINE ? "ex" : (item.pDiv ?? 0) >= 1 ? "div" : "ex";
  const p = marketView(item, u, anchors).price;
  if (p === null || !Number.isFinite(p)) return null;
  if (u === "div") {
    return anchors.divEx.p !== null && anchors.divEx.p > 0 ? p * anchors.divEx.p : item.pEx;
  }
  return p;
}

/** Which single market a non-orb item's chart should draw for `unit`. */
export function resolveChartMarket(
  item: Pick<PricedItem, "id" | "anc" | "dm">,
  unit: Unit,
): { source: Anchor; converted: boolean; label: string | null } {
  const wantedKey = UNIT_TO_KEY[unit];
  if (isOrbId(item.id) || item.dm === undefined) {
    return { source: isOrbId(item.id) ? wantedKey : item.anc, converted: false, label: null };
  }
  const isDirect = (item.dm & MARKET_BITS[wantedKey]) !== 0;
  const source: Anchor = isDirect ? wantedKey : item.anc;
  const converted = KEY_TO_UNIT[source] !== unit;
  return {
    source,
    converted,
    label: converted ? `Paid with ${MARKET_NAMES[source]}, shown in ${MARKET_NAMES[wantedKey]}` : null,
  };
}

export interface SeriesExtractionInput {
  item: Pick<PricedItem, "id" | "anc" | "dm">;
  unit: Unit;
  flip: boolean;
  latestHourId: number;
  hours: ReadonlyMap<number, HourTuple>;
  orbHours?: {
    divEx?: ReadonlyMap<number, HourTuple>;
    chaosEx?: ReadonlyMap<number, HourTuple>;
    divC?: ReadonlyMap<number, HourTuple>;
    exalted?: ReadonlyMap<number, HourTuple>;
  };
  solidMinVolDiv?: number;
}

export interface SeriesExtractionResult {
  points: HourPoint[];
  source: Anchor;
  converted: boolean;
  label: string | null;
}

/**
 * Extracts a single-market hourly series from packed HourTuples (handling mixed old 6-tuples and
 * new extended tuples seamlessly). Never mixes prices from different markets inside one line.
 */
export function extractSeriesPoints(input: SeriesExtractionInput): SeriesExtractionResult {
  const { item, unit, flip, latestHourId, hours, orbHours, solidMinVolDiv = 25 } = input;
  const isDiv = item.id === ANCHOR_IDS.DIVINE;
  const isChaos = item.id === ANCHOR_IDS.CHAOS;
  const isEx = item.id === ANCHOR_IDS.EXALTED;
  const isOrb = isDiv || isChaos || isEx;
  const directOrbPair = (isDiv && unit === "chaos") || (isChaos && unit === "div");
  const { source, converted, label } = resolveChartMarket(item, unit);

  if (hours.size === 0) {
    return { points: [], source, converted, label };
  }

  let minHour = Infinity;
  for (const h of hours.keys()) {
    if (h < minHour) minHour = h;
  }

  const out: HourPoint[] = [];
  const rates: OrbRates = { divEx: null, chaosEx: null, divC: null };
  const sourceIdx = MARKET_INDEX[source];
  const exalted = orbHours?.exalted;
  const divExPair = (isDiv && unit === "ex") || (isEx && unit === "div");

  for (let h = minHour; h <= latestHourId; h += 3600) {
    const tuple = hours.get(h);
    rates.divEx = orbHours?.divEx?.get(h)?.[0] ?? rates.divEx;
    rates.chaosEx = orbHours?.chaosEx?.get(h)?.[0] ?? rates.chaosEx;
    rates.divC = orbHours?.divC?.get(h)?.[0] ?? rates.divC;

    if (!tuple) {
      out.push({ tsSec: h, value: null, volDiv: 0, trust: 0, unusual: false });
      continue;
    }

    if (isOrb) {
      let value = tuple[0] ?? null;
      if (value !== null && directOrbPair) value = isDiv ? value : 1 / value;
      else if (value !== null) value = fromExalted(value, "e", unit, rates);
      if (value !== null && flip) value = 1 / value;

      let volDiv = tuple[1] ?? 0;
      if (exalted) {
        const ex = exalted.get(h);
        volDiv = ex && ex[4] === (divExPair ? 0 : 1) ? ex[1] : 0;
      }
      out.push({
        tsSec: h,
        value,
        volDiv,
        trust: tuple[3],
        unusual: (tuple[5] & FLAG_UNUSUAL) !== 0,
      });
      continue;
    }

    const isMulti = (tuple[5] & FLAG_MULTI_MARKET) !== 0 || tuple.length > 6;
    if (isMulti && item.dm !== undefined) {
      const rawP = (tuple[6 + sourceIdx * 2] as number | null | undefined) ?? null;
      const rawV = (tuple[7 + sourceIdx * 2] as number | null | undefined) ?? 0;
      if (rawP === null || !Number.isFinite(rawP) || rawP <= 0) {
        out.push({ tsSec: h, value: null, volDiv: 0, trust: 0, unusual: false });
        continue;
      }
      let value = converted ? convertDirectPrice(rawP, source, unit, rates) : rawP;
      if (value !== null && flip) value = 1 / value;
      if (value === null || !Number.isFinite(value) || value <= 0) {
        out.push({ tsSec: h, value: null, volDiv: 0, trust: 0, unusual: false });
        continue;
      }
      const trust: 0 | 1 | 2 =
        sourceIdx === tuple[4] ? tuple[3] : rawV >= solidMinVolDiv ? 2 : 1;
      const unusual = (tuple[5] & (FLAG_UNUSUAL_D << sourceIdx)) !== 0;
      out.push({ tsSec: h, value, volDiv: rawV, trust, unusual });
      continue;
    }

    // Old 6-tuple during mixed backfill.
    if (item.dm !== undefined) {
      // Never mix markets: only keep old hours recorded in the exact same market `source`.
      if (ANCHOR_ORDER[tuple[4]] !== source || tuple[0] === null || tuple[3] === 0) {
        out.push({ tsSec: h, value: null, volDiv: 0, trust: 0, unusual: false });
        continue;
      }
      let value = fromExalted(tuple[0], source, unit, rates);
      if (value !== null && flip) value = 1 / value;
      if (value === null || !Number.isFinite(value) || value <= 0) {
        out.push({ tsSec: h, value: null, volDiv: 0, trust: 0, unusual: false });
        continue;
      }
      out.push({
        tsSec: h,
        value,
        volDiv: tuple[1] ?? 0,
        trust: tuple[3],
        unusual: (tuple[5] & FLAG_UNUSUAL) !== 0,
      });
      continue;
    }

    // Legacy `latest` doc fallback (no `dm` field).
    let value = tuple[0] ?? null;
    if (value !== null) value = fromExalted(value, ANCHOR_ORDER[tuple[4]]!, unit, rates);
    if (value !== null && flip) value = 1 / value;
    out.push({
      tsSec: h,
      value,
      volDiv: tuple[1] ?? 0,
      trust: tuple[3],
      unusual: (tuple[5] & FLAG_UNUSUAL) !== 0,
    });
  }

  if (exalted && out.filter((p) => p.volDiv > 0).length < out.filter((p) => p.value !== null).length / 2) {
    for (const p of out) p.volDiv = 0;
  }

  return { points: out, source, converted, label };
}

/** Trades smaller than this many Divine an hour are too thin to base a route on. */
const ROUTE_MIN_DIV = 25;

export interface Route {
  via: Unit;
  /** What one unit of `from` gets by trading through `via`. */
  rate: number;
  gainPct: number;
}

/** A two-step trade between the three orbs that beats the direct market by at least `minGainPct`. */
export function betterRoute(from: Unit, to: Unit, anchors: AnchorQuotes, minGainPct = 3): Route | null {
  if (from === to) return null;
  const quotes = [anchors.divEx, anchors.chaosEx, anchors.divC];
  if (quotes.some((q) => q.p === null || q.p <= 0 || q.vDiv < ROUTE_MIN_DIV)) return null;
  const via = (["ex", "div", "chaos"] as const).find((u) => u !== from && u !== to)!;
  const direct = orbRate(from, to, anchors);
  const rate = orbRate(from, via, anchors) * orbRate(via, to, anchors);
  const gainPct = (rate / direct - 1) * 100;
  return gainPct >= minGainPct ? { via, rate, gainPct } : null;
}

function orbRate(from: Unit, to: Unit, a: AnchorQuotes): number {
  const table: Record<string, number> = {
    "div-ex": a.divEx.p!,
    "chaos-ex": a.chaosEx.p!,
    "div-chaos": a.divC.p!,
  };
  return table[`${from}-${to}`] ?? 1 / table[`${to}-${from}`]!;
}
