import {
  ANCHOR_IDS,
  ANCHOR_LIST,
  type AnchorId,
  type AnchorRates,
  type HourLeagueSnapshot,
  type ItemHourGap,
  type ItemHourPrice,
  type LastKnownMarket,
  type LastKnownPrice,
  type LastSaleRecord,
  type MarketKey,
  type MarketQuote,
  type PerMarketHour,
  type RawMarketRecord,
  type RawPairQuote,
  type SeriesSeed,
  type TrustLevel,
  type TrustThresholds,
} from "./types.ts";

// Unified limit: both SC and HC hit ~6.8-7% med / ~22% p90 at 25 Div/h.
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

const ANCHOR_KEY_BY_ID: Readonly<Record<AnchorId, MarketKey>> = {
  [ANCHOR_IDS.DIVINE]: "d",
  [ANCHOR_IDS.CHAOS]: "c",
  [ANCHOR_IDS.EXALTED]: "e",
};

const MARKET_DIRECT_BIT: Readonly<Record<MarketKey, number>> = {
  d: 1,
  c: 2,
  e: 4,
};

const ANCHOR_SET: ReadonlySet<string> = new Set<string>(ANCHOR_LIST);
export const WINDOW_168H_SECONDS = 167 * 3600;
const WINDOW_24H_SECONDS = 23 * 3600;
export const MAIN_MARKET_LEAD_HOURS = 17;
export const MAIN_MARKET_VOL_MIN_HOURS = 150;
export const MAIN_MARKET_VOL_FACTOR = 2;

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

function pickMainMarket(
  totals: AnchorWindowTotals,
  prevMain: AnchorId | null,
): {
  anchorId: AnchorId;
  hours168: number;
  volume168Div: number;
} {
  const maxDiv = Math.max(
    totals.div[ANCHOR_IDS.DIVINE],
    totals.div[ANCHOR_IDS.CHAOS],
    totals.div[ANCHOR_IDS.EXALTED],
  );
  const useDivTieBreak = maxDiv > 0;
  let leader: AnchorId = ANCHOR_TIE_ORDER[0]!;
  let bestHours = -1;
  let bestVol = -1;
  for (const a of ANCHOR_TIE_ORDER) {
    const h = totals.hours[a];
    const v = useDivTieBreak ? totals.div[a] : totals.ex[a];
    if (h > bestHours || (h === bestHours && v > bestVol)) {
      bestHours = h;
      bestVol = v;
      leader = a;
    }
  }

  let chosen = leader;
  if (prevMain && totals.hours[prevMain] > 0 && leader !== prevMain) {
    const candH = totals.hours[leader];
    const curH = totals.hours[prevMain];
    const candV = useDivTieBreak ? totals.div[leader] : totals.ex[leader];
    const curV = useDivTieBreak ? totals.div[prevMain] : totals.ex[prevMain];
    const leadsByHours = candH >= curH + MAIN_MARKET_LEAD_HOURS;
    const leadsByVolume =
      curH >= MAIN_MARKET_VOL_MIN_HOURS &&
      candH >= curH &&
      curV > 0 &&
      candV >= curV * MAIN_MARKET_VOL_FACTOR;
    if (!leadsByHours && !leadsByVolume) {
      chosen = prevMain;
    }
  }

  return {
    anchorId: chosen,
    hours168: totals.hours[chosen],
    volume168Div: totals.div[chosen],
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

export interface ComputeSeriesOptions {
  /**
   * Hours strictly before this timestamp only warm up the trailing 168h counts and 24h medians
   * (plus per-market quotes for prev24 lookup). They do not mutate the seeded firstSeen/prevMain/lastSale.
   */
  evaluateFromHourId?: number;
}

/**
 * Computes hourly snapshots across a trailing 168h window ([h - 167h, h], never future hours),
 * recording every traded market (Divine, Chaos, Exalted) with its direct price, volume, trust, and
 * independent per-market 24h unusual flag. Main market uses hysteresis (+17h, or 2x volume when
 * the incumbent traded >=150h) to prevent flip-flopping. Returns both snapshots and the end seed
 * so live single-hour runs stay bit-for-bit identical to a full replay.
 */
export function computeLeagueSeriesWithSeed(
  hours: ReadonlyArray<{ hourId: number; markets: readonly RawMarketRecord[] }>,
  league: string,
  thresholds: TrustThresholds = getTrustThresholds(league),
  seed?: SeriesSeed,
  options?: ComputeSeriesOptions,
): { snapshots: HourLeagueSnapshot[]; state: SeriesSeed } {
  const sorted = [...hours].sort((a, b) => a.hourId - b.hourId);
  const evaluateFrom = options?.evaluateFromHourId ?? -Infinity;
  const windowEntries: Array<{ hourId: number; directQuotesByItem: Map<string, MarketQuote[]> }> = [];
  const firstSeenByItem = new Map<string, number>(
    seed ? Object.entries(seed.firstSeen) : [],
  );
  const earliestWarmupSeen = new Map<string, number>();
  const previousAnchorByItem = new Map<string, AnchorId>(
    seed ? Object.entries(seed.prevMain) : [],
  );
  const lastSaleByItemMarket = new Map<string, Partial<Record<MarketKey, LastSaleRecord>>>();
  if (seed) {
    for (const [id, rec] of Object.entries(seed.lastSale)) {
      lastSaleByItemMarket.set(id, {
        ...(rec.d ? { d: { ...rec.d } } : {}),
        ...(rec.c ? { c: { ...rec.c } } : {}),
        ...(rec.e ? { e: { ...rec.e } } : {}),
      });
    }
  }
  // Newest known orb rates. In a quiet league an orb pair can go an hour without a trade.
  let knownDivInEx: number | null = null;
  let knownChaosInEx: number | null = null;
  let knownDivInChaos: number | null = null;
  const priceHistoryByItemMarket = new Map<string, Array<{ hourId: number; price: number }>>();
  const snapshots: HourLeagueSnapshot[] = [];

  for (const { hourId, markets } of sorted) {
    const core = extractHourCore(league, markets);
    if (isPrivateLeague(league)) {
      snapshots.push({
        hourId,
        league,
        anchors: core.anchors,
        items: {},
        gaps: {},
        unpricedItems: [],
        marketsByItem: {},
        directMaskByItem: {},
        lastKnownByItemMarket: {},
      });
      continue;
    }

    const window168Start = hourId - WINDOW_168H_SECONDS;
    const window24Start = hourId - WINDOW_24H_SECONDS;
    while (windowEntries.length > 0 && windowEntries[0]!.hourId < window168Start) {
      windowEntries.shift();
    }
    windowEntries.push({ hourId, directQuotesByItem: core.directQuotesByItem });

    const divInEx = core.rawDivEx?.price ?? null;
    const chaosInEx = core.rawChaosEx?.price ?? null;
    const divInChaos = core.rawDivChaos?.price ?? null;

    knownDivInEx = divInEx ?? knownDivInEx;
    knownChaosInEx = chaosInEx ?? knownChaosInEx;
    knownDivInChaos = divInChaos ?? knownDivInChaos;

    // Update per-market 24h price history and compute independent direct-market quotes + unusual flags.
    const marketsByItem: Record<string, Partial<Record<MarketKey, PerMarketHour>>> = {};
    for (const [itemId, quotes] of core.directQuotesByItem) {
      if (!earliestWarmupSeen.has(itemId)) earliestWarmupSeen.set(itemId, hourId);
      const itemMarkets: Partial<Record<MarketKey, PerMarketHour>> = {};
      for (const q of quotes) {
        const mk = ANCHOR_KEY_BY_ID[q.anchorId];
        let isUnusual = false;
        if (isPositiveFinite(q.priceInAnchor)) {
          const histKey = `${itemId}|${mk}`;
          const hist = priceHistoryByItemMarket.get(histKey) ?? [];
          while (hist.length > 0 && hist[0]!.hourId < window24Start) {
            hist.shift();
          }
          hist.push({ hourId, price: q.priceInAnchor });
          priceHistoryByItemMarket.set(histKey, hist);
          if (hist.length >= 3) {
            const med = computeMedian(hist.map((e) => e.price));
            if (med !== null && med > 0) {
              const ratio = q.priceInAnchor / med;
              isUnusual = ratio > 5 || ratio < 0.2;
            }
          }
        }
        itemMarkets[mk] = {
          anchorId: q.anchorId,
          price: q.priceInAnchor,
          min: q.minInAnchor,
          max: q.maxInAnchor,
          itemVolume: q.itemVolume,
          anchorVolume: q.anchorVolume,
          volumeInExalted: q.volumeInExalted,
          volumeInDivine: q.volumeInDivine,
          trust: classifyTrust(q.volumeInExalted, q.volumeInDivine, q.itemVolume, thresholds),
          isUnusual,
        };
      }
      marketsByItem[itemId] = itemMarkets;
    }

    const items: Record<string, ItemHourPrice> = {};
    const gaps: Record<string, ItemHourGap> = {};
    const directMaskByItem: Record<string, number> = {};
    const lastKnownByItemMarket: Record<string, Partial<Record<MarketKey, LastKnownMarket>>> = {};

    populateAnchorItems(
      items,
      core.anchors,
      core.rawDivEx,
      core.rawChaosEx,
      core.rawDivChaos,
      thresholds,
    );

    if (hourId < evaluateFrom) {
      // Populate items with independent trust/unusual for prev24 compatibility without mutating seed.
      for (const [itemId, itemMarkets] of Object.entries(marketsByItem)) {
        const quotes = core.directQuotesByItem.get(itemId) ?? [];
        if (quotes.length === 0) continue;
        const best = pickBestMarket(quotes);
        const mk = ANCHOR_KEY_BY_ID[best.anchorId];
        const pm = itemMarkets[mk]!;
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
          trust: pm.trust,
          altMarkets: quotes.filter((q) => q !== best),
          anchorChanged: false,
          previousAnchor: null,
          anchorHours24h: null,
          anchorVolume24hDiv: null,
          median24hEx: null,
          isUnusual: pm.isUnusual,
        };
      }
      snapshots.push({
        hourId,
        league,
        anchors: core.anchors,
        items,
        gaps,
        unpricedItems: [],
        marketsByItem,
        directMaskByItem,
        lastKnownByItemMarket,
      });
      continue;
    }

    // Record firstSeen for newly traded items in the evaluated range.
    for (const itemId of core.directQuotesByItem.keys()) {
      if (!firstSeenByItem.has(itemId)) {
        firstSeenByItem.set(itemId, hourId);
      }
    }

    // Count distinct traded hours and sum volume per (item, anchor) strictly over [hourId - 167h, hourId].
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

    for (const [itemId, totals] of totalsByItem) {
      if (!firstSeenByItem.has(itemId)) {
        firstSeenByItem.set(itemId, earliestWarmupSeen.get(itemId) ?? hourId);
      }
      const firstSeen = firstSeenByItem.get(itemId)!;
      const denom = Math.min(168, Math.max(1, Math.floor((hourId - firstSeen) / 3600) + 1));
      let dm = 0;
      for (const ancId of ANCHOR_TIE_ORDER) {
        const mk = ANCHOR_KEY_BY_ID[ancId];
        if (totals.hours[ancId] * 5 >= denom * 4) {
          dm |= MARKET_DIRECT_BIT[mk];
        }
      }
      directMaskByItem[itemId] = dm;

      const previousAnchor = previousAnchorByItem.get(itemId) ?? null;
      const { anchorId: selectedAnchor, hours168, volume168Div } = pickMainMarket(
        totals,
        previousAnchor,
      );
      const anchorChanged = previousAnchor !== null && previousAnchor !== selectedAnchor;

      const hourQuotes = core.directQuotesByItem.get(itemId) ?? [];
      const selectedQuote = hourQuotes.find((q) => q.anchorId === selectedAnchor);
      const altMarkets = hourQuotes.filter((q) => q.anchorId !== selectedAnchor);
      const itemMarkets = marketsByItem[itemId] ?? {};

      // Track last sale per market independently so gaps never cross markets.
      let itemLastSales = lastSaleByItemMarket.get(itemId);
      if (!itemLastSales) {
        itemLastSales = {};
        lastSaleByItemMarket.set(itemId, itemLastSales);
      }
      const itemLastKnown: Partial<Record<MarketKey, LastKnownMarket>> = {};
      for (const ancId of ANCHOR_TIE_ORDER) {
        const mk = ANCHOR_KEY_BY_ID[ancId];
        const pm = itemMarkets[mk];
        if (pm) {
          itemLastSales[mk] = { hourId, price: pm.price };
        } else {
          const prev = itemLastSales[mk];
          if (prev) {
            itemLastKnown[mk] = {
              hourId: prev.hourId,
              ageHours: (hourId - prev.hourId) / 3600,
              price: prev.price,
            };
          }
        }
      }
      if (Object.keys(itemLastKnown).length > 0) {
        lastKnownByItemMarket[itemId] = itemLastKnown;
      }

      const selectedKey = ANCHOR_KEY_BY_ID[selectedAnchor];
      if (selectedQuote) {
        const pm = itemMarkets[selectedKey]!;
        const converted = convertAnchorPrice(
          selectedQuote.priceInAnchor,
          selectedAnchor,
          divInEx,
          chaosInEx,
          divInChaos,
        );
        const histKey = `${itemId}|${selectedKey}`;
        const hist = priceHistoryByItemMarket.get(histKey) ?? [];
        const medDirect = hist.length >= 3 ? computeMedian(hist.map((e) => e.price)) : null;
        const medEx =
          medDirect !== null
            ? convertAnchorPrice(medDirect, selectedAnchor, divInEx, chaosInEx, divInChaos).priceInExalted
            : null;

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
          trust: pm.trust,
          altMarkets,
          anchorChanged,
          previousAnchor,
          anchorHours24h: hours168,
          anchorVolume24hDiv: volume168Div,
          median24hEx: medEx,
          isUnusual: pm.isUnusual,
        };
      } else {
        const sale = itemLastSales[selectedKey];
        const lastKnown: LastKnownPrice | null = sale
          ? {
              hourId: sale.hourId,
              ageHours: (hourId - sale.hourId) / 3600,
              ...convertAnchorPrice(
                sale.price,
                selectedAnchor,
                knownDivInEx,
                knownChaosInEx,
                knownDivInChaos,
              ),
              sourceAnchor: selectedAnchor,
            }
          : null;
        gaps[itemId] = {
          itemId,
          selectedAnchor,
          anchorChanged,
          previousAnchor,
          anchorHours24h: hours168,
          anchorVolume24hDiv: volume168Div,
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

    snapshots.push({
      hourId,
      league,
      anchors: core.anchors,
      items,
      gaps,
      unpricedItems,
      marketsByItem,
      directMaskByItem,
      lastKnownByItemMarket,
    });
  }

  const state: SeriesSeed = {
    firstSeen: Object.fromEntries(firstSeenByItem),
    prevMain: Object.fromEntries(previousAnchorByItem),
    lastSale: Object.fromEntries(lastSaleByItemMarket),
  };
  return { snapshots, state };
}

export function computeLeagueSeries(
  hours: ReadonlyArray<{ hourId: number; markets: readonly RawMarketRecord[] }>,
  league: string,
  thresholds: TrustThresholds = getTrustThresholds(league),
  seed?: SeriesSeed,
  options?: ComputeSeriesOptions,
): HourLeagueSnapshot[] {
  return computeLeagueSeriesWithSeed(hours, league, thresholds, seed, options).snapshots;
}
