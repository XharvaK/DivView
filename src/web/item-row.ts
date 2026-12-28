import { orbOf } from "../shared/pair.ts";
import type { Hit } from "../shared/search.ts";
import { changeIn, priceIn, type AnchorQuotes } from "../shared/units.ts";
import { starHtml } from "./favourites.ts";
import { ORB_NAMES, changeHtml, esc, iconHtml, itemHref, pricedHtml, unitOfItem } from "./format.ts";
import type { CompactItemLatest, LeagueKey } from "./types.ts";

function markedName(name: string, marks: Hit<unknown>["marks"]): string {
  let out = "";
  let at = 0;
  for (const [from, to] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (from < at) continue;
    out += `${esc(name.slice(at, from))}<mark>${esc(name.slice(from, to))}</mark>`;
    at = to;
  }
  return out + esc(name.slice(at));
}

/** One item in a list to choose from: star, icon, name and price, with a link so it opens in a new tab too. */
export function itemRow(
  { item, unit, marks }: Hit<CompactItemLatest>,
  o: { id: string; i: number; league: LeagueKey; anchors: AnchorQuotes; favs: ReadonlySet<string>; current?: boolean; change?: boolean },
): string {
  const u = unit ?? unitOfItem(item);
  // One Exalted is always one Exalted.
  const same = orbOf(item.id) === u;
  const price = same ? "" : pricedHtml(priceIn(item, u, o.anchors), u);
  const change = o.change && !same ? changeHtml(item.t === "g" ? null : changeIn(item, u, o.anchors)) : "";
  const wanted = unit ? ` <small>in ${ORB_NAMES[unit]}</small>` : "";
  return `<div class="row" id="${o.id}-${o.i}" role="option" data-i="${o.i}" aria-selected="false"${o.current ? ` aria-current="true"` : ""}>${starHtml(item.s, esc(item.n), o.favs.has(item.s), true)}<a tabindex="-1" href="${itemHref(item.s, o.league, unit ? { unit } : {})}">${iconHtml(item.id, "", true)}<span>${markedName(item.n, marks)}${wanted}</span>${price}${change}</a></div>`;
}
