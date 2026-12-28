import { ANCHOR_IDS } from "./types.ts";

export type Unit = "ex" | "div" | "chaos";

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
}

/** The orb an item was traded against: Divine, Chaos or Exalted. */
export type Anchor = "d" | "c" | "e";

/** Rates of one moment. */
export interface OrbRates {
  divEx: number | null;
  chaosEx: number | null;
  divC: number | null;
}

/**
 * Turns a stored Exalted price into `unit` along the way it was traded. An item bought with Chaos goes
 * Chaos to Divine directly. Going through Exalted instead would add the gap between the three orb
 * markets, which can be 10%.
 */
export function fromExalted(pEx: number, anc: Anchor, unit: Unit, r: OrbRates): number | null {
  if (unit === "ex") return pEx;
  const over = (n: number | null, by: number | null): number | null =>
    n !== null && by !== null && by > 0 ? n / by : null;
  if (unit === "div") return anc === "c" ? over(over(pEx, r.chaosEx), r.divC) : over(pEx, r.divEx);
  if (anc !== "d") return over(pEx, r.chaosEx);
  const inDiv = over(pEx, r.divEx);
  return inDiv !== null && r.divC !== null ? inDiv * r.divC : null;
}

const inv = (n: number | null): number | null => (n !== null && n > 0 ? 1 / n : null);

/** The change seen from the other side: if A doubles in B, B halves in A. */
export function invertChange(pct: number | null): number | null {
  if (pct === null || !Number.isFinite(pct) || pct <= -100) return null;
  return (100 / (100 + pct) - 1) * 100;
}

/** Price of one item in `unit`. Divine and Chaos use their own direct market with each other. */
export function priceIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  if (item.id === ANCHOR_IDS.DIVINE && unit === "chaos") return anchors.divC.p ?? item.pC;
  if (item.id === ANCHOR_IDS.CHAOS && unit === "div") return inv(anchors.divC.p) ?? item.pDiv;
  return unit === "div" ? item.pDiv : unit === "chaos" ? item.pC : item.pEx;
}

/**
 * 24h change of an item measured in `unit`. The collector stores every change in Exalted, so an item
 * shown in Divine has to have Divine's own move taken out, or the percentage contradicts the price.
 */
export function changeIn(item: PricedItem, unit: Unit, anchors: AnchorQuotes): number | null {
  if (item.id === ANCHOR_IDS.DIVINE && unit === "chaos") return anchors.divC.c24;
  if (item.id === ANCHOR_IDS.CHAOS && unit === "div") return invertChange(anchors.divC.c24);
  if (item.c24 === null || !Number.isFinite(item.c24)) return null;
  const growth = (q: AnchorQuote): number | null => (q.c24 === null || q.c24 <= -100 ? null : 1 + q.c24 / 100);
  const isOrb = item.id === ANCHOR_IDS.EXALTED || item.id === ANCHOR_IDS.DIVINE || item.id === ANCHOR_IDS.CHAOS;
  const now = fromExalted(1 + item.c24 / 100, isOrb ? "e" : item.anc, unit, {
    divEx: growth(anchors.divEx),
    chaosEx: growth(anchors.chaosEx),
    divC: growth(anchors.divC),
  });
  return now === null ? null : (now - 1) * 100;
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
