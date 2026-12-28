import {
  ANCHOR_IDS,
  ANCHOR_LIST,
  type AnchorId,
  type AnchorRates,
  type HourLeagueSnapshot,
  type ItemHourPrice,
  type MarketQuote,
  type RawMarketRecord,
  type RawPairQuote,
  type TrustLevel,
  type TrustThresholds,
} from "./types.ts";

// Calibrated from Phase 1 empirical marginal h2h curves (target: median <= 6.5%, p90 <= 20%).
export const LEAGUE_TRUST_THRESHOLDS: Readonly<Record<string, TrustThresholds>> = {
  "Conquerors of Wraeclast": { solidMinVolDiv: 60 },
  "HC Conquerors of Wraeclast": { solidMinVolDiv: 25 },
};

export const DEFAULT_TRUST_THRESHOLDS: TrustThresholds = {
  solidMinVolDiv: 60,
};

export function getTrustThresholds(league: string): TrustThresholds {
  return LEAGUE_TRUST_THRESHOLDS[league] ?? DEFAULT_TRUST_THRESHOLDS;
}

const ANCHOR_SET: ReadonlySet<string> = new Set<string>(ANCHOR_LIST);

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

export function computeLeagueHour(
  hourId: number,
  league: string,
  markets: readonly RawMarketRecord[],
  thresholds: TrustThresholds = DEFAULT_TRUST_THRESHOLDS,
): HourLeagueSnapshot {
  const emptyAnchors: AnchorRates = {
    divineInExalted: null,
    chaosInExalted: null,
    divineInChaos: null,
    triangleGapPct: null,
  };

  if (isPrivateLeague(league)) {
    return { hourId, league, anchors: emptyAnchors, items: {}, unpricedItems: [] };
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

  const items: Record<string, ItemHourPrice> = {};

  // Populate the 3 anchor orbs directly from their own markets without forcing consistency.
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
    };
  }

  for (const [itemId, quotes] of directQuotesByItem) {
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
    };
  }

  const unpricedItems: string[] = [];
  for (const itemId of allTradedItems) {
    if (!items[itemId]) {
      unpricedItems.push(itemId);
    }
  }
  unpricedItems.sort();

  return { hourId, league, anchors, items, unpricedItems };
}
