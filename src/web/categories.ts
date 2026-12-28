import { CATEGORY_NAMES, VISIBLE_CATEGORIES, type CategoryName, type CompactItemLatest } from "./types.ts";

export function categoryOf(item: CompactItemLatest): CategoryName {
  if (item.id.includes("Logbook")) return "fragments";
  return CATEGORY_NAMES[item.cat] ?? "other";
}

/** Categories that have something in them, in their usual order. */
export function categoriesIn(items: readonly CompactItemLatest[]): CategoryName[] {
  const present = new Set(items.map(categoryOf));
  return VISIBLE_CATEGORIES.filter((c) => present.has(c));
}
