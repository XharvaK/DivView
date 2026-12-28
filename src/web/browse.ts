import type { Side } from "../shared/pair.ts";
import { orbOf } from "../shared/pair.ts";
import { searchItems, type Hit } from "../shared/search.ts";
import { categoriesIn, categoryOf } from "./categories.ts";
import { favourites } from "./favourites.ts";
import { itemRow } from "./item-row.ts";
import { SEARCH_ICON } from "./item-search.ts";
import { CATEGORY_LABELS, type CategoryName, type CompactItemLatest, type LatestDocPayload, type LeagueKey } from "./types.ts";

/** Last one first in the list. Everything that is not an orb gets -1 and follows. */
const ORB_ORDER: ReadonlyArray<ReturnType<typeof orbOf>> = ["chaos", "ex", "div"];

type Tab = CategoryName | "all" | "favourites";

export interface Browse {
  /** The side whose list is open. */
  readonly side: Side | null;
  toggle(side: Side): void;
  /** Puts the cursor into its search box. */
  open(): void;
  close(): void;
}

/**
 * The list that opens under one of the two orbs on an item page: search, categories and every item
 * with its price. `anchor` finds the button it hangs from, which is redrawn whenever prices change.
 */
export function mountBrowse(
  host: HTMLElement,
  opts: {
    data: () => LatestDocPayload | null;
    league: () => LeagueKey;
    /** Id of what a side shows now. */
    current: (side: Side) => string | null;
    anchor: (side: Side) => HTMLElement | null;
    onPick: (side: Side, item: CompactItemLatest) => void;
  },
): Browse {
  host.className = "card browse";
  host.hidden = true;
  host.setAttribute("role", "dialog");
  host.innerHTML = `<label class="find">${SEARCH_ICON}<input type="search" placeholder="Search" aria-label="Search all items" role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="browse-list" autocomplete="off" spellcheck="false"></label>
    <div class="browse-cats" role="group" aria-label="Category"></div>
    <div class="rows browse-list" id="browse-list" role="listbox" aria-label="Items"></div>`;
  const input = host.querySelector("input")!;
  const cats = host.querySelector<HTMLElement>(".browse-cats")!;
  const list = host.querySelector<HTMLElement>(".browse-list")!;
  const hasMouse = matchMedia("(pointer: fine)");

  let side: Side | null = null;
  let tab: Tab = "all";
  let shown: CompactItemLatest[] = [];
  let active = -1;

  const draw = (): void => {
    const data = opts.data();
    if (!data || !side) return;
    const favs = favourites();
    const tabs: Tab[] = ["all", "favourites", ...categoriesIn(data.items)];
    if (!tabs.includes(tab)) tab = "all";
    const q = input.value.trim();
    cats.innerHTML = tabs
      .map((t) => `<button type="button" data-browse="${t}" aria-pressed="${!q && t === tab}">${t === "favourites" ? "Favourites" : CATEGORY_LABELS[t]}</button>`)
      .join("");

    // The three orbs first, then whatever is traded most.
    const rank = (it: CompactItemLatest): number => ORB_ORDER.indexOf(orbOf(it.id));
    const byUse = (a: CompactItemLatest, b: CompactItemLatest): number =>
      rank(b) - rank(a) || b.vDiv - a.vDiv || a.n.localeCompare(b.n);
    const pinned = q || tab !== "all" ? [] : data.items.filter((it) => favs.has(it.s)).sort(byUse);
    const rest = data.items
      .filter((it) => (tab === "all" ? !favs.has(it.s) : tab === "favourites" ? favs.has(it.s) : categoryOf(it) === tab))
      .sort(byUse);
    // One side is chosen here, so a wanted orb for the other side ("mirror ex") does not matter.
    const hits: Array<Hit<CompactItemLatest>> = q
      ? searchItems(data.items, q, (it) => favs.has(it.s)).map((h) => ({ ...h, unit: null }))
      : [...pinned, ...rest].map((item) => ({ item, unit: null, marks: [] }));
    shown = [...new Set(hits.map((h) => h.item))];
    const here = opts.current(side);
    const rows = shown.map((it, i) =>
      itemRow(hits.find((h) => h.item === it)!, {
        id: "browse",
        i,
        league: opts.league(),
        anchors: data.anchors,
        favs,
        current: it.id === here,
      }),
    );
    if (pinned.length > 0) {
      rows.splice(pinned.length, 0, `<h3>${CATEGORY_LABELS.all}</h3>`);
      rows.unshift(`<h3>Favourites</h3>`);
    }
    list.innerHTML =
      rows.join("") ||
      `<p class="empty">${!q && tab === "favourites" ? "Click the star next to an item to keep it here." : "Nothing with that name."}</p>`;
    list.scrollTop = 0;
    mark(q && shown.length > 0 ? 0 : -1);
  };

  const mark = (to: number): void => {
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    active = to;
    const row = to >= 0 ? document.getElementById(`browse-${to}`) : null;
    if (!row) return input.removeAttribute("aria-activedescendant");
    row.setAttribute("aria-selected", "true");
    row.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", row.id);
  };

  /** Hangs under its button, but never sticks out of the card. */
  const place = (): void => {
    const card = host.offsetParent;
    const anchor = side && opts.anchor(side);
    if (!card || !anchor) return;
    const c = card.getBoundingClientRect();
    const a = anchor.getBoundingClientRect();
    const edge = 10;
    const left = a.left + a.width / 2 - c.left - host.offsetWidth / 2;
    host.style.left = `${Math.max(edge, Math.min(left, c.width - host.offsetWidth - edge))}px`;
    // Below both names, because a long one on the other side can take three lines on a phone.
    const bottom = Math.max(...(["left", "right"] as const).map((s) => opts.anchor(s)?.getBoundingClientRect().bottom ?? 0));
    host.style.top = `${bottom - c.top + 4}px`;
  };

  const expand = (which: Side, on: boolean): void => {
    opts.anchor(which)?.setAttribute("aria-expanded", String(on));
  };

  const close = (): void => {
    if (!side) return;
    const was = side;
    const hadFocus = host.contains(document.activeElement);
    side = null;
    host.hidden = true;
    input.value = "";
    expand(was, false);
    if (hadFocus) opts.anchor(was)?.focus({ preventScroll: true });
  };

  const open = (next: Side): void => {
    close();
    side = next;
    host.hidden = false;
    host.setAttribute("aria-label", `Choose what to show on the ${next}`);
    expand(next, true);
    draw();
    place();
    // On a phone the keyboard would cover the list, so there the search waits for a tap.
    if (hasMouse.matches) input.focus({ preventScroll: true });
  };

  const pick = (i: number): void => {
    const it = shown[i];
    const at = side;
    if (!it || !at) return;
    const same = it.id === opts.current(at);
    close();
    if (!same) opts.onPick(at, it);
  };

  input.addEventListener("input", draw);
  host.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && shown.length > 0) {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      mark(active < 0 ? (step > 0 ? 0 : shown.length - 1) : (active + step + shown.length) % shown.length);
    } else if (e.key === "Enter" && e.target === input) {
      e.preventDefault();
      pick(active);
    }
  });
  host.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    const chosen = el.closest<HTMLElement>("[data-browse]")?.dataset["browse"];
    if (chosen) {
      tab = chosen as Tab;
      input.value = "";
      draw();
      if (hasMouse.matches) input.focus({ preventScroll: true });
      else cats.querySelector<HTMLElement>(`[data-browse="${chosen}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      return;
    }
    // The page itself handles stars. The list keeps its order until it is drawn again, so nothing jumps.
    if (el.closest("[data-fav]")) return;
    const row = el.closest<HTMLElement>("[data-i]");
    // A new tab or window opens as with any other link.
    if (!row || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    pick(Number(row.dataset["i"]));
  });
  host.addEventListener("focusout", (e) => {
    const to = e.relatedTarget as Node | null;
    if (to && !host.contains(to) && !(to instanceof Element && to.closest("[data-side]"))) close();
  });
  document.addEventListener("pointerdown", (e) => {
    const el = e.target as Element;
    // The buttons themselves are left out: their click opens, closes or moves the list.
    if (side && !host.contains(el) && !el.closest("[data-side]")) close();
  });
  addEventListener("resize", place);

  return {
    get side() {
      return side;
    },
    toggle: (which) => (side === which ? close() : open(which)),
    open: () => input.focus({ preventScroll: true }),
    close,
  };
}
