import type { HourTuple, LatestMarketTuple, Unit } from "../shared/units.ts";

export type { HourTuple, LatestMarketTuple };

export type LeagueKey = "sc" | "hc";
export type UnitKey = Unit;
export type CategoryName =
  | "currency"
  | "omens"
  | "essences"
  | "soulcores"
  | "fragments"
  | "gems"
  | "other";

export const CATEGORY_NAMES: readonly CategoryName[] = [
  "currency",
  "omens",
  "essences",
  "soulcores",
  "fragments",
  "gems",
  "other",
];

export const VISIBLE_CATEGORIES: readonly CategoryName[] = [
  "currency",
  "omens",
  "essences",
  "soulcores",
  "fragments",
  "gems",
];

export const CATEGORY_LABELS: Readonly<Record<CategoryName | "all", string>> = {
  currency: "Currency",
  omens: "Omens",
  essences: "Essences",
  soulcores: "Runes & cores",
  fragments: "Fragments",
  gems: "Gems",
  other: "All items",
  all: "All items",
};

export interface CompactItemLatest {
  id: string;
  s: string;
  n: string;
  cat: number;
  pEx: number | null;
  pDiv: number | null;
  pC: number | null;
  c24: number | null;
  vDiv: number;
  u: number;
  anc: "d" | "c" | "e";
  t: "s" | "t" | "g";
  un?: 1;
  sh?: 1;
  age?: number;
  dm?: number;
  m?: Array<LatestMarketTuple | null>;
}

export interface LatestDocPayload {
  hourId: number;
  league: string;
  anchors: {
    divEx: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    chaosEx: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    divC: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    triGapPct: number | null;
  };
  movers: {
    up: Array<{ id: string; c24: number; pEx: number }>;
    down: Array<{ id: string; c24: number; pEx: number }>;
  };
  counts: { solid: number; thin: number; gap: number; unusual: number };
  items: CompactItemLatest[];
}

export interface TodayCategoryPayload {
  dayUtc: string;
  league: string;
  category: CategoryName;
  items: Record<string, Record<string, HourTuple>>;
}

export interface HistoryMonthPayload {
  month: string;
  league: string;
  itemId: string;
  hours: Record<string, HourTuple>;
}

/** `firstMonth` is the UTC month the league started in: there is no history to ask for before it. */
export const LEAGUE_CONFIG: Readonly<Record<LeagueKey, { name: string; slug: string; firstMonth: string }>> = {
  sc: { name: "Conquerors of Wraeclast", slug: "conquerors-of-wraeclast", firstMonth: "2026-12" },
  hc: { name: "HC Conquerors of Wraeclast", slug: "hc-conquerors-of-wraeclast", firstMonth: "2026-12" },
};
