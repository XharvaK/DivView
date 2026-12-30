export const ANCHOR_IDS = {
  DIVINE: "Metadata/Items/Currency/CurrencyModValues",
  EXALTED: "Metadata/Items/Currency/CurrencyAddModToRare",
  CHAOS: "Metadata/Items/Currency/CurrencyRerollRare",
} as const;

export const PAIR_DIV_CHAOS_ID = "Pair/DivineInChaos";

export type AnchorId = (typeof ANCHOR_IDS)[keyof typeof ANCHOR_IDS];
export type MarketKey = "d" | "c" | "e";

export const ANCHOR_LIST: readonly AnchorId[] = [
  ANCHOR_IDS.DIVINE,
  ANCHOR_IDS.EXALTED,
  ANCHOR_IDS.CHAOS,
];

export interface RawMarketRecord {
  league: string;
  market_id: string;
  market_pair: [string, string];
  volume_traded: Record<string, number>;
  lowest_stock?: Record<string, number>;
  highest_stock?: Record<string, number>;
  lowest_ratio?: Record<string, number>;
  highest_ratio?: Record<string, number>;
}

export interface RawHourResponse {
  next_change_id: number | string;
  markets: RawMarketRecord[];
}

export type TrustLevel = "solid" | "thin" | "no_trade";

export interface TrustThresholds {
  solidMinVolEx?: number;
  solidMinVolDiv?: number;
  solidMinUnits?: number;
}

export interface RawPairQuote {
  baseId: string;
  quoteId: string;
  price: number;
  min: number | null;
  max: number | null;
  baseVolume: number;
  quoteVolume: number;
}

export interface MarketQuote {
  itemId: string;
  anchorId: AnchorId;
  priceInAnchor: number;
  minInAnchor: number | null;
  maxInAnchor: number | null;
  itemVolume: number;
  anchorVolume: number;
  volumeInExalted: number | null;
  volumeInDivine: number | null;
}

export interface AnchorRates {
  divineInExalted: MarketQuote | null;
  chaosInExalted: MarketQuote | null;
  divineInChaos: MarketQuote | null;
  triangleGapPct: number | null;
}

export interface LastKnownPrice {
  hourId: number;
  ageHours: number;
  priceInExalted: number | null;
  priceInDivine: number | null;
  priceInChaos: number | null;
  sourceAnchor: AnchorId;
}

export interface ItemHourGap {
  itemId: string;
  selectedAnchor: AnchorId;
  anchorChanged: boolean;
  previousAnchor: AnchorId | null;
  anchorHours24h: number;
  anchorVolume24hDiv: number;
  altMarkets: MarketQuote[];
  lastKnown: LastKnownPrice | null;
}

export interface ItemHourPrice {
  itemId: string;
  priceInExalted: number | null;
  priceInDivine: number | null;
  priceInChaos: number | null;
  sourceAnchor: AnchorId;
  priceInSourceAnchor: number;
  minInSourceAnchor: number | null;
  maxInSourceAnchor: number | null;
  itemVolume: number;
  anchorVolume: number;
  volumeInExalted: number | null;
  volumeInDivine: number | null;
  trust: TrustLevel;
  altMarkets: MarketQuote[];
  anchorChanged: boolean;
  previousAnchor: AnchorId | null;
  anchorHours24h: number | null;
  anchorVolume24hDiv: number | null;
  median24hEx: number | null;
  isUnusual: boolean;
}

export interface PerMarketHour {
  anchorId: AnchorId;
  price: number;
  min: number | null;
  max: number | null;
  itemVolume: number;
  anchorVolume: number;
  volumeInExalted: number | null;
  volumeInDivine: number | null;
  trust: TrustLevel;
  isUnusual: boolean;
}

export interface LastSaleRecord {
  hourId: number;
  price: number;
}

export interface LastKnownMarket {
  hourId: number;
  ageHours: number;
  price: number;
}

export interface SeriesSeed {
  firstSeen: Record<string, number>;
  prevMain: Record<string, AnchorId>;
  lastSale: Record<string, Partial<Record<MarketKey, LastSaleRecord>>>;
}

export interface HourLeagueSnapshot {
  hourId: number;
  league: string;
  anchors: AnchorRates;
  items: Record<string, ItemHourPrice>;
  gaps: Record<string, ItemHourGap>;
  unpricedItems: string[];
  marketsByItem?: Record<string, Partial<Record<MarketKey, PerMarketHour>>>;
  directMaskByItem?: Record<string, number>;
  lastKnownByItemMarket?: Record<string, Partial<Record<MarketKey, LastKnownMarket>>>;
}
