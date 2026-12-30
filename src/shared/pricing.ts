import {
  ANCHOR_IDS,
  ANCHOR_LIST,
  type AnchorId,
  type AnchorRates,
  type HourLeagueSnapshot,
  type ItemHourGap,
  type ItemHourPrice,
  type LastKnownPrice,
  type MarketQuote,
  type RawMarketRecord,
  type RawPairQuote,
  type TrustLevel,
  type TrustThresholds,
} from "./types.ts";

// Unified limit under the 24h anchor: both SC and HC hit ~6.3% med / ~20% p90 at 25 Div/h.
// Re-check after full league backfill (48h weekend sample is small).
export const LEAGUE_TRUST_THRESHOLDS: Readonly<Record<string, TrustThresholds>> = {
  "Conquerors of Wraeclast": { solidMinVolDiv: 25 },
  "HC Conquerors of Wraeclast": { solidMinVolDiv: 25 },
};

export const DEFAULT_TRUST_THRESHOLDS: TrustThresholds = {
  solidMinVolDiv: 25,
};

const ANCHOR_TIE_ORDER: readonly AnchorId[] = [
  ANCHOR_IDS.DIVINE,
  ANCHOR_IDS.CHAOS,
  ANCHOR_IDS.EXALTED,
];

const ANCHOR_SET: ReadonlySet<string> = new Set<string>(ANCHOR_LIST);
const WINDOW_24H_SECONDS = 23 * 3600;

export function getTrustThresholds(league: string): TrustThresholds {
  return LEAGUE_TRUST_THRESHOLDS[league] ?? DEFAULT_TRUST_THRESHOLDS;
}

export function isPrivateLeague(league: string): boolean {
  return /\(PL\d+\)/.test(league);
}

export function isAnchorId(id: string): id is AnchorId {
  return ANCHOR_SET.has(id);
}

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function extractPairQuote(
  record: RawMarketRecord,
  baseId: string,
  quoteId: string,
): RawPairQuote | null {
  const [p0, p1] = record.market_pair;
  const matchesForward = p0 === baseId && p1 === quoteId;
  const matchesReverse = p0 === quoteId && p1 === baseId;
  if (!matchesForward && !matchesReverse) {
    return null;
  }

  const baseVolume = record.volume_traded[baseId] ?? 0;
  const quoteVolume = record.volume_traded[quoteId] ?? 0;
  if (!isPositiveFinite(baseVolume) || !isPositiveFinite(quoteVolume)) {
    return null;
  }

  const price = quoteVolume / baseVolume;
  if (!isPositiveFinite(price)) {
    return null;
  }

  const ratios: number[] = [];
  for (const ratioMap of [record.lowest_ratio, record.highest_ratio]) {
    if (!ratioMap) continue;
    const rb = ratioMap[baseId];
    const rq = ratioMap[quoteId];
    if (isPositiveFinite(rb) && isPositiveFinite(rq)) {
      const r = rq / rb;
      if (isPositiveFinite(r)) {
        ratios.push(r);
      }
    }
  }

  const min = ratios.length > 0 ? Math.min(...ratios) : null;
  const max = ratios.length > 0 ? Math.max(...ratios) : null;

  return {
    baseId,
    quoteId,
    price,
    min,
    max,
    baseVolume,
    quoteVolume,
  };
}

export function classifyTrust(
  volumeInExalted: number | null,
  volumeInDivine: number | null,
  itemVolume: number,
  thresholds: TrustThresholds,
): TrustLevel {
  if (!isPositiveFinite(itemVolume)) {
    return "no_trade";
  }

  const checks: boolean[] = [];
  if (thresholds.solidMinVolEx !== undefined) {
    checks.push(
      volumeInExalted !== null &&
        Number.isFinite(volumeInExalted) &&
        volumeInExalted >= thresholds.solidMinVolEx,
    );
  }
  if (thresholds.solidMinVolDiv !== undefined) {
    checks.push(
      volumeInDivine !== null &&
        Number.isFinite(volumeInDivine) &&
        volumeInDivine >= thresholds.solidMinVolDiv,
    );
  }
  if (thresholds.solidMinUnits !== undefined) {
    checks.push(itemVolume >= thresholds.solidMinUnits);
  }

  if (checks.length === 0) {
    return "thin";
  }
  return checks.every(Boolean) ? "solid" : "thin";
}

function toMarketQuote(
  raw: RawPairQuote,
  anchorId: AnchorId,
  divInEx: number | null,
  chaosInEx: number | null,
  divInChaos: number | null,
): MarketQuote {
  let volumeInExalted: number | null = null;
  let volumeInDivine: number | null = null;

  if (anchorId === ANCHOR_IDS.EXALTED) {
    volumeInExalted = raw.quoteVolume;
    volumeInDivine = divInEx !== null ? raw.quoteVolume / divInEx : null;
  } else if (anchorId === ANCHOR_IDS.DIVINE) {
    volumeInDivine = raw.quoteVolume;
    volumeInExalted = divInEx !== null ? raw.quoteVolume * divInEx : null;
  } else if (anchorId === ANCHOR_IDS.CHAOS) {
    volumeInExalted = chaosInEx !== null ? raw.quoteVolume * chaosInEx : null;
    volumeInDivine =
      divInChaos !== null
        ? raw.quoteVolume / divInChaos
        : volumeInExalted !== null && divInEx !== null
          ? volumeInExalted / divInEx
          : null;
  }

  return {
    itemId: raw.baseId,
    anchorId,
    priceInAnchor: raw.price,
    minInAnchor: raw.min,
    maxInAnchor: raw.max,
    itemVolume: raw.baseVolume,
    anchorVolume: raw.quoteVolume,
    volumeInExalted,
    volumeInDivine,
  };
}

function convertAnchorPrice(
  priceInAnchor: number,
  sourceAnchor: AnchorId,
  divInEx: number | null,
  chaosInEx: number | null,
  divInChaos: number | null,
): {
  priceInExalted: number | null;
  priceInDivine: number | null;
  priceInChaos: number | null;
} {
  if (sourceAnchor === ANCHOR_IDS.EXALTED) {
    return {
      priceInExalted: priceInAnchor,
      priceInDivine: divInEx !== null ? priceInAnchor / divInEx : null,
      priceInChaos: chaosInEx !== null ? priceInAnchor / chaosInEx : null,
    };
  }
  if (sourceAnchor === ANCHOR_IDS.DIVINE) {
    return {
      priceInExalted: divInEx !== null ? priceInAnchor * divInEx : null,
      priceInDivine: priceInAnchor,
      priceInChaos: divInChaos !== null ? priceInAnchor * divInChaos : null,
    };
  }
  return {
    priceInExalted: chaosInEx !== null ? priceInAnchor * chaosInEx : null,
    priceInDivine: divInChaos !== null ? priceInAnchor / divInChaos : null,
    priceInChaos: priceInAnchor,
  };
}

function pickBestMarket(quotes: MarketQuote[]): MarketQuote {
  let best = quotes[0]!;
  for (let i = 1; i < quotes.length; i++) {
    const candidate = quotes[i]!;
    const bestVolEx = best.volumeInExalted ?? -1;
    const candVolEx = candidate.volumeInExalted ?? -1;
    if (candVolEx > bestVolEx) {
      best = candidate;
      continue;
    }
    if (candVolEx === bestVolEx) {
      const bestVolDiv = best.volumeInDivine ?? -1;
      const candVolDiv = candidate.volumeInDivine ?? -1;
      if (candVolDiv > bestVolDiv) {
        best = candidate;
      } else if (candVolDiv === bestVolDiv && candidate.itemVolume > best.itemVolume) {
        best = candidate;
      }
    }
  }
  return best;
}

function extractHourCore(league: string, markets: readonly RawMarketRecord[]): {
  anchors: AnchorRates;
  rawDivEx: RawPairQuote | null;
  rawChaosEx: RawPairQuote | null;
  rawDivChaos: RawPairQuote | null;
  directQuotesByItem: Map<string, MarketQuote[]>;
  allTradedItems: Set<string>;
} {
  const emptyAnchors: AnchorRates = {
    divineInExalted: null,
    chaosInExalted: null,
    divineInChaos: null,
    triangleGapPct: null,
  };

  if (isPrivateLeague(league)) {
    return {
      anchors: emptyAnchors,
      rawDivEx: null,
      rawChaosEx: null,
      rawDivChaos: null,
      directQuotesByItem: new Map(),
      allTradedItems: new Set(),
    };
  }

  const leagueMarkets = markets.filter(
    (m) => m.league === league && !isPrivateLeague(m.league),
  );

  let rawDivEx: RawPairQuote | null = null;
  let rawChaosEx: RawPairQuote | null = null;
  let rawDivChaos: RawPairQuote | null = null;

  for (const rec of leagueMarkets) {
    if (!rawDivEx) {
      rawDivEx = extractPairQuote(rec, ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED);
    }
    if (!rawChaosEx) {
      rawChaosEx = extractPairQuote(rec, ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED);
    }
    if (!rawDivChaos) {
      rawDivChaos = extractPairQuote(rec, ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS);
    }
  }

  const divInEx = rawDivEx?.price ?? null;
  const chaosInEx = rawChaosEx?.price ?? null;
  const divInChaos = rawDivChaos?.price ?? null;

  const triangleGapPct =
    divInEx !== null && chaosInEx !== null && divInChaos !== null
      ? ((divInChaos * chaosInEx) / divInEx - 1) * 100
      : null;

  const anchors: AnchorRates = {
    divineInExalted: rawDivEx
      ? toMarketQuote(rawDivEx, ANCHOR_IDS.EXALTED, divInEx, chaosInEx, divInChaos)
      : null,
    chaosInExalted: rawChaosEx
      ? toMarketQuote(rawChaosEx, ANCHOR_IDS.EXALTED, divInEx, chaosInEx, divInChaos)
      : null,
    divineInChaos: rawDivChaos
      ? toMarketQuote(rawDivChaos, ANCHOR_IDS.CHAOS, divInEx, chaosInEx, divInChaos)
      : null,
    triangleGapPct,
  };

  const directQuotesByItem = new Map<string, MarketQuote[]>();
  const allTradedItems = new Set<string>();

  for (const rec of leagueMarkets) {
    const [a, b] = rec.market_pair;
    const va = rec.volume_traded[a] ?? 0;
    const vb = rec.volume_traded[b] ?? 0;
    if (!isPositiveFinite(va) || !isPositiveFinite(vb)) {
      continue;
    }

    allTradedItems.add(a);
    allTradedItems.add(b);

    const aIsAnchor = isAnchorId(a);
    const bIsAnchor = isAnchorId(b);
    if (aIsAnchor && bIsAnchor) {
      continue;
    }

    if (bIsAnchor && !aIsAnchor) {
      const raw = extractPairQuote(rec, a, b);
      if (raw) {
        const list = directQuotesByItem.get(a) ?? [];
        list.push(toMarketQuote(raw, b, divInEx, chaosInEx, divInChaos));
        directQuotesByItem.set(a, list);
      }
    } else if (aIsAnchor && !bIsAnchor) {
      const raw = extractPairQuote(rec, b, a);
      if (raw) {
        const list = directQuotesByItem.get(b) ?? [];
        list.push(toMarketQuote(raw, a, divInEx, chaosInEx, divInChaos));
        directQuotesByItem.set(b, list);
      }
    }
  }

  return { anchors, rawDivEx, rawChaosEx, rawDivChaos, directQuotesByItem, allTradedItems };
}

function populateAnchorItems(
  items: Record<string, ItemHourPrice>,
  anchors: AnchorRates,
  rawDivEx: RawPairQuote | null,
  rawChaosEx: RawPairQuote | null,
  rawDivChaos: RawPairQuote | null,
  thresholds: TrustThresholds,
): void {
  const divInEx = rawDivEx?.price ?? null;
  const chaosInEx = rawChaosEx?.price ?? null;
  const divInChaos = rawDivChaos?.price ?? null;

  const divQuotes: MarketQuote[] = [];
  if (anchors.divineInExalted) divQuotes.push(anchors.divineInExalted);
  if (anchors.divineInChaos) divQuotes.push(anchors.divineInChaos);
  if (divQuotes.length > 0) {
    const best = pickBestMarket(divQuotes);
    const alts = divQuotes.filter((q) => q !== best);
    items[ANCHOR_IDS.DIVINE] = {
      itemId: ANCHOR_IDS.DIVINE,
      priceInExalted: divInEx,
      priceInDivine: 1,
      priceInChaos: divInChaos,
      sourceAnchor: best.anchorId,
      priceInSourceAnchor: best.priceInAnchor,
      minInSourceAnchor: best.minInAnchor,
      maxInSourceAnchor: best.maxInAnchor,
      itemVolume: best.itemVolume,
      anchorVolume: best.anchorVolume,
      volumeInExalted: best.volumeInExalted,
      volumeInDivine: best.volumeInDivine,
      trust: classifyTrust(
        best.volumeInExalted,
        best.volumeInDivine,
        best.itemVolume,
        thresholds,
      ),
      altMarkets: alts,
      anchorChanged: false,
      previousAnchor: null,
      anchorHours24h: null,
      anchorVolume24hDiv: null,
      median24hEx: null,
      isUnusual: false,
    };
  }

  if (anchors.chaosInExalted || anchors.divineInChaos) {
    const chaosQuotes: MarketQuote[] = [];
    if (anchors.chaosInExalted) chaosQuotes.push(anchors.chaosInExalted);
    if (rawDivChaos) {
      const chaosVsDiv: RawPairQuote = {
        baseId: ANCHOR_IDS.CHAOS,
        quoteId: ANCHOR_IDS.DIVINE,
        price: 1 / rawDivChaos.price,
        min: rawDivChaos.max !== null ? 1 / rawDivChaos.max : null,
        max: rawDivChaos.min !== null ? 1 / rawDivChaos.min : null,
        baseVolume: rawDivChaos.quoteVolume,
        quoteVolume: rawDivChaos.baseVolume,
      };
      chaosQuotes.push(
        toMarketQuote(chaosVsDiv, ANCHOR_IDS.DIVINE, divInEx, chaosInEx, divInChaos),
      );
    }
    const best = pickBestMarket(chaosQuotes);
    const alts = chaosQuotes.filter((q) => q !== best);
    items[ANCHOR_IDS.CHAOS] = {
      itemId: ANCHOR_IDS.CHAOS,
      priceInExalted: chaosInEx,
      priceInDivine: divInChaos !== null ? 1 / divInChaos : null,
      priceInChaos: 1,
      sourceAnchor: best.anchorId,
      priceInSourceAnchor: best.priceInAnchor,
      minInSourceAnchor: best.minInAnchor,
      maxInSourceAnchor: best.maxInAnchor,
      itemVolume: best.itemVolume,
      anchorVolume: best.anchorVolume,
      volumeInExalted: best.volumeInExalted,
      volumeInDivine: best.volumeInDivine,
      trust: classifyTrust(
        best.volumeInExalted,
        best.volumeInDivine,
        best.itemVolume,
        thresholds,
      ),
      altMarkets: alts,
      anchorChanged: false,
      previousAnchor: null,
      anchorHours24h: null,
      anchorVolume24hDiv: null,
      median24hEx: null,
      isUnusual: false,
    };
  }

  if (anchors.divineInExalted || anchors.chaosInExalted) {
    const exQuotes: MarketQuote[] = [];
    if (rawDivEx) {
      const exVsDiv: RawPairQuote = {
        baseId: ANCHOR_IDS.EXALTED,
        quoteId: ANCHOR_IDS.DIVINE,
        price: 1 / rawDivEx.price,
        min: rawDivEx.max !== null ? 1 / rawDivEx.max : null,
        max: rawDivEx.min !== null ? 1 / rawDivEx.min : null,
        baseVolume: rawDivEx.quoteVolume,
        quoteVolume: rawDivEx.baseVolume,
      };
      exQuotes.push(
        toMarketQuote(exVsDiv, ANCHOR_IDS.DIVINE, divInEx, chaosInEx, divInChaos),
      );
    }
    if (rawChaosEx) {
      const exVsChaos: RawPairQuote = {
        baseId: ANCHOR_IDS.EXALTED,
        quoteId: ANCHOR_IDS.CHAOS,
        price: 1 / rawChaosEx.price,
        min: rawChaosEx.max !== null ? 1 / rawChaosEx.max : null,
        max: rawChaosEx.min !== null ? 1 / rawChaosEx.min : null,
        baseVolume: rawChaosEx.quoteVolume,
        quoteVolume: rawChaosEx.baseVolume,
      };
      exQuotes.push(
        toMarketQuote(exVsChaos, ANCHOR_IDS.CHAOS, divInEx, chaosInEx, divInChaos),
      );
    }
    const best = pickBestMarket(exQuotes);
    const alts = exQuotes.filter((q) => q !== best);
    items[ANCHOR_IDS.EXALTED] = {
      itemId: ANCHOR_IDS.EXALTED,
      priceInExalted: 1,
      priceInDivine: divInEx !== null ? 1 / divInEx : null,
      priceInChaos: chaosInEx !== null ? 1 / chaosInEx : null,
      sourceAnchor: best.anchorId,
      priceInSourceAnchor: best.priceInAnchor,
      minInSourceAnchor: best.minInAnchor,
      maxInSourceAnchor: best.maxInAnchor,
      itemVolume: best.itemVolume,
      anchorVolume: best.anchorVolume,
      volumeInExalted: best.volumeInExalted,
      volumeInDivine: best.volumeInDivine,
      trust: classifyTrust(
        best.volumeInExalted,
        best.volumeInDivine,
        best.itemVolume,
        thresholds,
      ),
      altMarkets: alts,
      anchorChanged: false,
      previousAnchor: null,
      anchorHours24h: null,
      anchorVolume24hDiv: null,
      median24hEx: null,
      isUnusual: false,
    };
  }
}

export function computeLeagueHour(
  hourId: number,
  league: string,
  markets: readonly RawMarketRecord[],
  thresholds: TrustThresholds = getTrustThresholds(league),
): HourLeagueSnapshot {
  const core = extractHourCore(league, markets);
  const items: Record<string, ItemHourPrice> = {};
  if (isPrivateLeague(league)) {
    return { hourId, league, anchors: core.anchors, items, gaps: {}, unpricedItems: [] };
  }

  populateAnchorItems(
    items,
    core.anchors,
    core.rawDivEx,
    core.rawChaosEx,
    core.rawDivChaos,
    thresholds,
  );

  const divInEx = core.rawDivEx?.price ?? null;
  const chaosInEx = core.rawChaosEx?.price ?? null;
  const divInChaos = core.rawDivChaos?.price ?? null;

  for (const [itemId, quotes] of core.directQuotesByItem) {
    const best = pickBestMarket(quotes);
    const altMarkets = quotes.filter((q) => q !== best);
    const converted = convertAnchorPrice(
      best.priceInAnchor,
      best.anchorId,
      divInEx,
      chaosInEx,
      divInChaos,
    );
    items[itemId] = {
      itemId,
      priceInExalted: converted.priceInExalted,
      priceInDivine: converted.priceInDivine,
      priceInChaos: converted.priceInChaos,
      sourceAnchor: best.anchorId,
      priceInSourceAnchor: best.priceInAnchor,
      minInSourceAnchor: best.minInAnchor,
      maxInSourceAnchor: best.maxInAnchor,
      itemVolume: best.itemVolume,
      anchorVolume: best.anchorVolume,
      volumeInExalted: best.volumeInExalted,
      volumeInDivine: best.volumeInDivine,
      trust: classifyTrust(
        best.volumeInExalted,
        best.volumeInDivine,
        best.itemVolume,
        thresholds,
      ),
      altMarkets,
      anchorChanged: false,
      previousAnchor: null,
      anchorHours24h: null,
      anchorVolume24hDiv: null,
      median24hEx: null,
      isUnusual: false,
    };
  }

  const unpricedItems: string[] = [];
  for (const itemId of core.allTradedItems) {
    if (!items[itemId]) {
      unpricedItems.push(itemId);
    }
  }
  unpricedItems.sort();

  return { hourId, league, anchors: core.anchors, items, gaps: {}, unpricedItems };
}

interface AnchorWindowTotals {
  hours: Record<AnchorId, number>;
  div: Record<AnchorId, number>;
  ex: Record<AnchorId, number>;
}

function makeEmptyTotals(): AnchorWindowTotals {
  return {
    hours: {
      [ANCHOR_IDS.DIVINE]: 0,
      [ANCHOR_IDS.CHAOS]: 0,
      [ANCHOR_IDS.EXALTED]: 0,
    },
    div: {
      [ANCHOR_IDS.DIVINE]: 0,
      [ANCHOR_IDS.CHAOS]: 0,
      [ANCHOR_IDS.EXALTED]: 0,
    },
    ex: {
      [ANCHOR_IDS.DIVINE]: 0,
      [ANCHOR_IDS.CHAOS]: 0,
      [ANCHOR_IDS.EXALTED]: 0,
    },
  };
}

function pick24hAnchor(totals: AnchorWindowTotals): {
  anchorId: AnchorId;
  hours24h: number;
  volume24hDiv: number;
} {
  const maxDiv = Math.max(
    totals.div[ANCHOR_IDS.DIVINE],
    totals.div[ANCHOR_IDS.CHAOS],
    totals.div[ANCHOR_IDS.EXALTED],
  );
  const useDivTieBreak = maxDiv > 0;
  let bestAnchor: AnchorId = ANCHOR_TIE_ORDER[0]!;
  let bestHours = -1;
  let bestVol = -1;
  for (const a of ANCHOR_TIE_ORDER) {
    const h = totals.hours[a];
    const v = useDivTieBreak ? totals.div[a] : totals.ex[a];
    if (h > bestHours || (h === bestHours && v > bestVol)) {
      bestHours = h;
      bestVol = v;
      bestAnchor = a;
    }
  }
  return {
    anchorId: bestAnchor,
    hours24h: totals.hours[bestAnchor],
    volume24hDiv: totals.div[bestAnchor],
  };
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Computes hourly snapshots using a trailing 24h anchor ([h - 23h, h], never future hours):
 * picks the market with trades in the most distinct hours, breaking ties by Divine volume.
 * If an item's 24h anchor did not trade in hour h, records a gap with last known price and age
 * instead of jumping to another market. That price stays what it was in the orb the item last sold
 * for, and follows the rates of hour h in the other two, so that the three never contradict each other. Flags prices >5x away from trailing 24h median as unusual.
 */
export function computeLeagueSeries(
  hours: ReadonlyArray<{ hourId: number; markets: readonly RawMarketRecord[] }>,
  league: string,
  thresholds: TrustThresholds = getTrustThresholds(league),
): HourLeagueSnapshot[] {
  const sorted = [...hours].sort((a, b) => a.hourId - b.hourId);
  const windowEntries: Array<{ hourId: number; directQuotesByItem: Map<string, MarketQuote[]> }> = [];
  const previousAnchorByItem = new Map<string, AnchorId>();
  const lastSaleByItem = new Map<string, { hourId: number; priceInAnchor: number; anchorId: AnchorId }>();
  // Newest known orb rates. In a quiet league an orb pair can go an hour without a trade.
  let knownDivInEx: number | null = null;
  let knownChaosInEx: number | null = null;
  let knownDivInChaos: number | null = null;
  const priceHistoryByItem = new Map<string, Array<{ hourId: number; priceEx: number }>>();
  const snapshots: HourLeagueSnapshot[] = [];

  for (const { hourId, markets } of sorted) {
    const core = extractHourCore(league, markets);
    if (isPrivateLeague(league)) {
      snapshots.push({ hourId, league, anchors: core.anchors, items: {}, gaps: {}, unpricedItems: [] });
      continue;
    }

    const windowStart = hourId - WINDOW_24H_SECONDS;
    while (windowEntries.length > 0 && windowEntries[0]!.hourId < windowStart) {
      windowEntries.shift();
    }
    windowEntries.push({ hourId, directQuotesByItem: core.directQuotesByItem });

    // Count distinct traded hours and sum volume per (item, anchor) strictly over [hourId - 23h, hourId].
    const totalsByItem = new Map<string, AnchorWindowTotals>();
    for (const entry of windowEntries) {
      for (const [itemId, quotes] of entry.directQuotesByItem) {
        let totals = totalsByItem.get(itemId);
        if (!totals) {
          totals = makeEmptyTotals();
          totalsByItem.set(itemId, totals);
        }
        const seenAnchors = new Set<AnchorId>();
        for (const q of quotes) {
          if (!seenAnchors.has(q.anchorId)) {
            seenAnchors.add(q.anchorId);
            totals.hours[q.anchorId] += 1;
          }
          if (q.volumeInDivine !== null && Number.isFinite(q.volumeInDivine)) {
            totals.div[q.anchorId] += q.volumeInDivine;
          }
          if (q.volumeInExalted !== null && Number.isFinite(q.volumeInExalted)) {
            totals.ex[q.anchorId] += q.volumeInExalted;
          }
        }
      }
    }

    const items: Record<string, ItemHourPrice> = {};
    const gaps: Record<string, ItemHourGap> = {};

    populateAnchorItems(
      items,
      core.anchors,
      core.rawDivEx,
      core.rawChaosEx,
      core.rawDivChaos,
      thresholds,
    );

    const divInEx = core.rawDivEx?.price ?? null;
    const chaosInEx = core.rawChaosEx?.price ?? null;
    const divInChaos = core.rawDivChaos?.price ?? null;

    knownDivInEx = divInEx ?? knownDivInEx;
    knownChaosInEx = chaosInEx ?? knownChaosInEx;
    knownDivInChaos = divInChaos ?? knownDivInChaos;

    for (const [itemId, totals] of totalsByItem) {
      const { anchorId: selectedAnchor, hours24h, volume24hDiv } = pick24hAnchor(totals);
      const previousAnchor = previousAnchorByItem.get(itemId) ?? null;
      const anchorChanged = previousAnchor !== null && previousAnchor !== selectedAnchor;

      const hourQuotes = core.directQuotesByItem.get(itemId) ?? [];
      const selectedQuote = hourQuotes.find((q) => q.anchorId === selectedAnchor);
      const altMarkets = hourQuotes.filter((q) => q.anchorId !== selectedAnchor);

      if (selectedQuote) {
        const converted = convertAnchorPrice(
          selectedQuote.priceInAnchor,
          selectedAnchor,
          divInEx,
          chaosInEx,
          divInChaos,
        );

        let median24hEx: number | null = null;
        let isUnusual = false;
        if (converted.priceInExalted !== null && isPositiveFinite(converted.priceInExalted)) {
          const hist = priceHistoryByItem.get(itemId) ?? [];
          while (hist.length > 0 && hist[0]!.hourId < windowStart) {
            hist.shift();
          }
          hist.push({ hourId, priceEx: converted.priceInExalted });
          priceHistoryByItem.set(itemId, hist);
          if (hist.length >= 3) {
            median24hEx = computeMedian(hist.map((e) => e.priceEx));
            if (median24hEx !== null && median24hEx > 0) {
              const ratio = converted.priceInExalted / median24hEx;
              isUnusual = ratio > 5 || ratio < 0.2;
            }
          }
        }

        items[itemId] = {
          itemId,
          priceInExalted: converted.priceInExalted,
          priceInDivine: converted.priceInDivine,
          priceInChaos: converted.priceInChaos,
          sourceAnchor: selectedAnchor,
          priceInSourceAnchor: selectedQuote.priceInAnchor,
          minInSourceAnchor: selectedQuote.minInAnchor,
          maxInSourceAnchor: selectedQuote.maxInAnchor,
          itemVolume: selectedQuote.itemVolume,
          anchorVolume: selectedQuote.anchorVolume,
          volumeInExalted: selectedQuote.volumeInExalted,
          volumeInDivine: selectedQuote.volumeInDivine,
          trust: classifyTrust(
            selectedQuote.volumeInExalted,
            selectedQuote.volumeInDivine,
            selectedQuote.itemVolume,
            thresholds,
          ),
          altMarkets,
          anchorChanged,
          previousAnchor,
          anchorHours24h: hours24h,
          anchorVolume24hDiv: volume24hDiv,
          median24hEx,
          isUnusual,
        };
        lastSaleByItem.set(itemId, {
          hourId,
          priceInAnchor: selectedQuote.priceInAnchor,
          anchorId: selectedAnchor,
        });
      } else {
        const sale = lastSaleByItem.get(itemId);
        const lastKnown: LastKnownPrice | null = sale
          ? {
              hourId: sale.hourId,
              ageHours: (hourId - sale.hourId) / 3600,
              ...convertAnchorPrice(
                sale.priceInAnchor,
                sale.anchorId,
                knownDivInEx,
                knownChaosInEx,
                knownDivInChaos,
              ),
              sourceAnchor: sale.anchorId,
            }
          : null;
        gaps[itemId] = {
          itemId,
          selectedAnchor,
          anchorChanged,
          previousAnchor,
          anchorHours24h: hours24h,
          anchorVolume24hDiv: volume24hDiv,
          altMarkets,
          lastKnown,
        };
      }

      previousAnchorByItem.set(itemId, selectedAnchor);
    }

    const unpricedItems: string[] = [];
    for (const itemId of core.allTradedItems) {
      if (!items[itemId] && !gaps[itemId]) {
        unpricedItems.push(itemId);
      }
    }
    unpricedItems.sort();

    snapshots.push({ hourId, league, anchors: core.anchors, items, gaps, unpricedItems });
  }

  return snapshots;
}
