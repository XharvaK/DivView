import {
  FLAG_UNUSUAL,
  MARKET_BITS,
  MARKET_INDEX,
  UNIT_TO_KEY,
  isOrbId,
  type AnchorQuotes,
  type PricedItem,
  type Unit,
} from "./units.ts";

export interface GapLineLayout {
  maxRem: number;
  minStepRem: number;
}

export const DESKTOP_LAYOUT: Readonly<GapLineLayout> = { maxRem: 34, minStepRem: 6.5 };
export const NARROW_LAYOUT: Readonly<GapLineLayout> = { maxRem: 16.5, minStepRem: 5.4 };

const ORB_ORDER: readonly Unit[] = ["ex", "chaos", "div"];

export interface GapOrb {
  unit: Unit;
  price: number;
  valueInDiv: number;
  pctRaw: number;
  pct: number;
  inverted: boolean;
  shownPrice: number;
  caption: string;
  isLowest: boolean;
  isHighest: boolean;
  samePrice: boolean;
  xRem: number;
  xNarrowRem: number;
}

export interface GapLine {
  orbs: GapOrb[];
  gapPctRaw: number;
  samePrice: boolean;
  widthRem: number;
  widthNarrowRem: number;
}

function layoutLine(
  pcts: readonly number[],
  gapPctRaw: number,
  layout: GapLineLayout,
): { widthRem: number; xs: number[] } {
  const n = pcts.length;
  const minWidth = (n - 1) * layout.minStepRem;
  const widthRem = Math.min(layout.maxRem, Math.max(minWidth, layout.maxRem * (gapPctRaw / 50)));
  if (n === 2) {
    return { widthRem, xs: [0, widthRem] };
  }
  const rawMid = gapPctRaw > 0 ? widthRem * (pcts[1]! / gapPctRaw) : widthRem / 2;
  const mid = Math.min(widthRem - layout.minStepRem, Math.max(layout.minStepRem, rawMid));
  return { widthRem, xs: [0, mid, widthRem] };
}

function toDivValue(unit: Unit, price: number, anchors: AnchorQuotes): number | null {
  if (unit === "div") return price;
  const rate = unit === "chaos" ? anchors.divC.p : anchors.divEx.p;
  if (rate === null || !Number.isFinite(rate) || rate <= 0) return null;
  const v = price / rate;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Builds the multi-currency comparison line for a non-orb item from its solid,
 * non-unusual, direct markets compared in Divine using same-hour orb rates.
 * Returns null when the item is one of the three orbs or fewer than two markets qualify.
 */
export function buildGapLine(item: PricedItem, anchors: AnchorQuotes): GapLine | null {
  if (isOrbId(item.id) || item.dm === undefined || item.m === undefined) return null;

  const eligible: Array<{ unit: Unit; price: number; valueInDiv: number }> = [];
  for (let i = 0; i < ORB_ORDER.length; i++) {
    const unit = ORB_ORDER[i]!;
    const key = UNIT_TO_KEY[unit];
    if ((item.dm & MARKET_BITS[key]) === 0) continue;
    const tuple = item.m[MARKET_INDEX[key]];
    if (!tuple) continue;
    const [price, , , trustCode, flags = 0] = tuple;
    if (price === null || !Number.isFinite(price) || price <= 0) continue;
    if (trustCode !== 2) continue;
    if ((flags & FLAG_UNUSUAL) !== 0) continue;
    const valueInDiv = toDivValue(unit, price, anchors);
    if (valueInDiv === null) continue;
    eligible.push({ unit, price, valueInDiv });
  }

  if (eligible.length < 2) return null;

  eligible.sort((a, b) => {
    if (a.valueInDiv !== b.valueInDiv) return a.valueInDiv - b.valueInDiv;
    return ORB_ORDER.indexOf(a.unit) - ORB_ORDER.indexOf(b.unit);
  });

  const lo = eligible[0]!.valueInDiv;
  const hi = eligible[eligible.length - 1]!.valueInDiv;
  const gapPctRaw = (hi / lo - 1) * 100;
  const samePrice = gapPctRaw < 1;
  const pcts = eligible.map((e) => (e.valueInDiv / lo - 1) * 100);

  const desktop = layoutLine(pcts, gapPctRaw, DESKTOP_LAYOUT);
  const narrow = layoutLine(pcts, gapPctRaw, NARROW_LAYOUT);

  const orbs: GapOrb[] = eligible.map((e, i) => {
    const pctRaw = pcts[i]!;
    const pct = Math.round(pctRaw);
    const isLowest = i === 0;
    const isHighest = !samePrice && i === eligible.length - 1;
    const inverted = e.price < 1;
    const shownPrice = inverted ? 1 / e.price : e.price;
    const caption = samePrice ? "same price" : isLowest || pct === 0 ? "lowest" : `+${pct}%`;
    return {
      unit: e.unit,
      price: e.price,
      valueInDiv: e.valueInDiv,
      pctRaw,
      pct,
      inverted,
      shownPrice,
      caption,
      isLowest,
      isHighest,
      samePrice,
      xRem: desktop.xs[i]!,
      xNarrowRem: narrow.xs[i]!,
    };
  });

  return {
    orbs,
    gapPctRaw,
    samePrice,
    widthRem: desktop.widthRem,
    widthNarrowRem: narrow.widthRem,
  };
}

/** Accessible name and tooltip sentence for a currency button on the comparison line. */
export function gapOrbLabel(
  orb: GapOrb,
  itemName: string,
  orbFullName: string,
  formattedPrice: string,
): string {
  const first = orb.inverted
    ? `1 ${orbFullName} buys ${formattedPrice} ${itemName}.`
    : `1 ${itemName} costs ${formattedPrice} ${orbFullName}.`;
  const second = orb.samePrice
    ? "Same price."
    : orb.isLowest
      ? "Lowest price."
      : orb.pct === 0
        ? "Same as the lowest price."
        : `Worth ${orb.pct}% more than the lowest price.`;
  return `${first} ${second}`;
}
