export type LeagueKey = "sc" | "hc";
export type UnitKey = "ex" | "div" | "chaos";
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
  soulcores: "Soul cores",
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

export type HourTuple = [number | null, number, number, 0 | 1 | 2, 0 | 1 | 2, number];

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

export type DailyTuple = [string, number | null, number, number, number, number];

export interface DailyItemPayload {
  league: string;
  itemId: string;
  days: Record<string, DailyTuple>;
}

export const LEAGUE_CONFIG: Readonly<Record<LeagueKey, { name: string; slug: string; label: string }>> = {
  sc: { name: "Conquerors of Wraeclast", slug: "conquerors-of-wraeclast", label: "Softcore" },
  hc: { name: "HC Conquerors of Wraeclast", slug: "hc-conquerors-of-wraeclast", label: "Hardcore" },
};
