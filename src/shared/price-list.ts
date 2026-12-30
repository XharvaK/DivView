import { changeIn, priceIn, sortPriceInEx, type AnchorQuotes, type PricedItem } from "./units.ts";

/**
 * All prices of one league as plain text, for AI assistants and scripts. They get it with one request
 * and without unpacking anything. The collector stores it next to the packed prices of the website.
 * Many assistants cut a page off after 40,000 characters, so the rows are kept as short as possible.
 */

export interface ListedItem extends PricedItem {
  n: string;
  cat: number;
  /** Items traded in the hour. */
  u: number;
  t: "s" | "t" | "g";
  un?: 1;
  age?: number;
}

export interface ListedPrices {
  hourId: number;
  league: string;
  anchors: AnchorQuotes;
  items: readonly ListedItem[];
}

const CATEGORY_TITLES = ["Currency", "Omens", "Essences", "Runes and soul cores", "Fragments", "Gems", "Other"];

/** Document id of the list, next to the league's packed prices. */
export function priceListId(leagueSlug: string): string {
  return `${leagueSlug}-prices`;
}

export function isHardcore(league: string): boolean {
  return league.startsWith("HC ");
}

/** As many digits as matter, three below 1, never in the form 1e-7. */
export function plainPrice(n: number | null, digits: 3 | 4 = 4): string {
  if (n === null || !Number.isFinite(n) || n <= 0) return "?";
  if (n >= 1000) return String(Math.round(n));
  const decimals = Math.min(12, Math.max(0, (n < 1 ? 3 : digits) - 1 - Math.floor(Math.log10(n))));
  return n.toFixed(decimals).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
}

export function plainChange(pct: number | null): string {
  if (pct === null || !Number.isFinite(pct)) return "?";
  const n = Math.round(pct);
  return n > 0 ? `+${n}%` : `${n === 0 ? 0 : n}%`;
}

/** "2026-12-28 21:00 to 22:00 UTC" */
export function hourText(hourId: number): string {
  const at = (sec: number): string => new Date(sec * 1000).toISOString();
  return `${at(hourId).slice(0, 10)} ${at(hourId).slice(11, 16)} to ${at(hourId + 3600).slice(11, 16)} UTC`;
}

/** How far a price can be trusted, in one word. The head of the list explains them. */
export function trustNote(it: ListedItem): string {
  if (it.t === "g") return it.age === undefined ? "none" : `none ${it.age}h`;
  if (it.un === 1) return "unusual";
  return it.t === "t" ? "few" : "ok";
}

export function priceListText(d: ListedPrices): string {
  const { divEx, chaosEx, divC } = d.anchors;
  const lines = [
    "DivView: Path of Exile 2 Currency Exchange prices (https://divview.web.app)",
    `League: ${d.league} (${isHardcore(d.league) ? "Hardcore" : "Softcore"})`,
    `Hour: ${hourText(d.hourId)}. Usually renewed 10 to 35 minutes after every full hour.`,
    `Main rates: 1 Divine Orb = ${plainPrice(divEx.p)} Exalted Orb. 1 Divine Orb = ${plainPrice(divC.p)} Chaos Orb. 1 Chaos Orb = ${plainPrice(chaosEx.p)} Exalted Orb.`,
    "Prices are for 1 item: the average of all trades completed in that hour, buying and selling together. They are not live offers.",
    "The Exalted, Divine and Chaos prices can come from different markets, so they do not have to match each other at the main rates.",
    'Trust: "ok" = traded a lot. "few" = few trades, worth less than 25 Divine in the hour, the price can jump. "none 5h" = no trades, the last known price is 5 hours old. "unusual" = more than 5 times away from its own 24 h median, do not rely on it.',
    "Each category is sorted from the highest price to the lowest.",
  ];
  CATEGORY_TITLES.forEach((title, cat) => {
    const items = d.items
      .filter((it) => (cat === 6 ? it.cat >= 6 || it.cat < 0 : it.cat === cat))
      .sort((a, b) => (sortPriceInEx(b, d.anchors) ?? 0) - (sortPriceInEx(a, d.anchors) ?? 0) || a.n.localeCompare(b.n));
    if (items.length === 0) return;
    lines.push("", `## ${title}`, "Item|Exalted|Divine|Chaos|24 h change in Exalted|Trust");
    for (const it of items) {
      const price = (["ex", "div", "chaos"] as const).map((u) => plainPrice(priceIn(it, u, d.anchors), 3));
      const change = it.t === "g" ? "?" : plainChange(changeIn(it, "ex", d.anchors));
      lines.push([it.n, ...price, change, trustNote(it)].join("|"));
    }
  });
  return `${lines.join("\n")}\n`;
}
