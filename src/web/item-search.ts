import { searchItems, type Hit } from "../shared/search.ts";
import { favourites } from "./favourites.ts";
import { itemRow } from "./item-row.ts";
import { recent } from "./recent.ts";
import type { CompactItemLatest, LatestDocPayload, LeagueKey, UnitKey } from "./types.ts";

export const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>';

const MAX_HITS = 30;
const MAX_POPULAR = 12;

export interface ItemSearch {
  readonly input: HTMLInputElement;
  /** Opens the search wherever the page is scrolled to. */
  open(): void;
  /** Draws the open list again, after new prices or another league. */
  refresh(): void;
}

/**
 * The search in the header. Empty, it offers what was looked at lately, the favourites and what is
 * traded most. On phones, and when the header is scrolled away, it opens at the top of the screen.
 */
export function mountSearch(
  host: HTMLElement,
  opts: {
    data: () => LatestDocPayload | null;
    league: () => LeagueKey;
    /** Slug of the item on the page, which needs no way back to itself. */
    current?: () => string | null;
    /** Opens an item without loading the page again. Without it the link is followed. */
    onPick?: (item: CompactItemLatest, unit: UnitKey | null) => void;
  },
): ItemSearch {
  const hint = matchMedia("(hover: hover) and (pointer: fine)").matches ? "Search, or just start typing" : "Search";
  host.innerHTML = `<div class="search">
      <div class="search-top"><label class="find">${SEARCH_ICON}<input type="search" placeholder="${hint}" aria-label="Search an item" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="search-list" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go"></label><button type="button" class="search-close">Cancel</button></div>
      <div class="card search-panel" hidden><div class="rows" id="search-list" role="listbox" aria-label="Items"></div></div>
    </div>`;
  const box = host.querySelector<HTMLElement>(".search")!;
  const input = host.querySelector("input")!;
  const panel = host.querySelector<HTMLElement>(".search-panel")!;
  const list = host.querySelector<HTMLElement>(".rows")!;
  const narrow = matchMedia("(max-width: 680px)");
  let hits: Array<Hit<CompactItemLatest>> = [];
  let active = -1;

  const mark = (to: number): void => {
    list.querySelector('[aria-selected="true"]')?.setAttribute("aria-selected", "false");
    active = to;
    const row = to >= 0 ? document.getElementById(`search-${to}`) : null;
    if (!row) return input.removeAttribute("aria-activedescendant");
    row.setAttribute("aria-selected", "true");
    if (to === 0) list.scrollTop = 0;
    else row.scrollIntoView({ block: "nearest" });
    input.setAttribute("aria-activedescendant", row.id);
  };

  /** What is offered before anything is typed. */
  const suggestions = (items: readonly CompactItemLatest[]): Array<[string, CompactItemLatest[]]> => {
    const bySlug = new Map(items.map((it) => [it.s, it]));
    const used = new Set([opts.current?.()]);
    const take = (list: Iterable<CompactItemLatest | undefined>, max: number): CompactItemLatest[] => {
      const out: CompactItemLatest[] = [];
      for (const it of list) {
        if (out.length === max) break;
        if (!it || used.has(it.s)) continue;
        used.add(it.s);
        out.push(it);
      }
      return out;
    };
    const popular = [...items].sort((a, b) => b.vDiv - a.vDiv);
    return [
      ["Looked at lately", take(recent().map((s) => bySlug.get(s)), 5)],
      ["Favourites", take([...favourites()].map((s) => bySlug.get(s)), 20)],
      ["Most traded", take(popular, MAX_POPULAR)],
    ];
  };

  const draw = (): void => {
    if (panel.hidden) return;
    const data = opts.data();
    if (!data) {
      hits = [];
      list.innerHTML = `<p class="empty">Loading prices…</p>`;
      return mark(-1);
    }
    const favs = favourites();
    const q = input.value.trim();
    const row = (hit: Hit<CompactItemLatest>, i: number): string =>
      itemRow(hit, { id: "search", i, league: opts.league(), anchors: data.anchors, favs, change: true });
    if (q) {
      hits = searchItems(data.items, q, (it) => favs.has(it.s)).slice(0, MAX_HITS);
      list.innerHTML = hits.map(row).join("") || `<p class="empty">Nothing with that name.</p>`;
      return mark(hits.length > 0 ? 0 : -1);
    }
    hits = [];
    list.innerHTML = suggestions(data.items)
      .filter(([, items]) => items.length > 0)
      .map(([title, items]) => {
        const rows = items.map((item) => row({ item, unit: null, marks: [] }, hits.push({ item, unit: null, marks: [] }) - 1));
        return `<h3>${title}</h3>${rows.join("")}`;
      })
      .join("");
    list.scrollTop = 0;
    mark(-1);
  };

  /** On a phone the list has to end above the keyboard. */
  const fit = (): void => {
    if (panel.hidden) return;
    const seen = window.visualViewport?.height ?? innerHeight;
    list.style.maxHeight = `${Math.max(160, Math.min(544, seen - panel.getBoundingClientRect().top - 24))}px`;
  };

  /** Before the box gets the focus, so that the page does not jump up to the header. */
  const dock = (): void => {
    if (!panel.hidden || !(narrow.matches || host.getBoundingClientRect().top < 0)) return;
    host.style.height = `${host.offsetHeight}px`;
    box.classList.add("docked");
  };

  const show = (): void => {
    if (!panel.hidden) return;
    dock();
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
    draw();
    fit();
  };

  const close = (): void => {
    if (panel.hidden) return;
    panel.hidden = true;
    input.value = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    box.classList.remove("docked");
    host.style.height = "";
    input.blur();
  };

  const pick = (i: number, newTab = false): void => {
    const hit = hits[i];
    const href = document.getElementById(`search-${i}`)?.querySelector("a")?.href;
    if (!hit || !href) return;
    if (newTab) return void window.open(href, "_blank", "noopener");
    close();
    if (opts.onPick) opts.onPick(hit.item, hit.unit);
    else location.href = href;
  };

  input.addEventListener("focus", show);
  input.addEventListener("input", () => {
    show();
    draw();
  });
  input.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      // The first Escape empties the box, the next one closes it.
      if (input.value === "") return close();
      input.value = "";
      return draw();
    }
    if (hits.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      mark(active < 0 ? (step > 0 ? 0 : hits.length - 1) : (active + step + hits.length) % hits.length);
    } else if (e.key === "Enter" && active >= 0) {
      e.preventDefault();
      pick(active, e.ctrlKey || e.metaKey);
    }
  });
  // Going to another window and back keeps the search open. Only leaving it on this page closes it.
  input.addEventListener("blur", () => {
    if (document.activeElement !== input) close();
  });
  // Keep the focus in the box while a row or a star is pressed.
  panel.addEventListener("mousedown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const el = e.target as HTMLElement;
    if (el.closest("[data-fav]")) return;
    const row = el.closest<HTMLElement>("[data-i]");
    if (!row || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    pick(Number(row.dataset["i"]));
  });
  host.querySelector(".search-close")!.addEventListener("click", close);
  document.addEventListener("pointerdown", (e) => {
    if (!host.contains(e.target as Node)) close();
  });
  window.visualViewport?.addEventListener("resize", fit);
  addEventListener("resize", fit);

  return {
    input,
    open: () => {
      dock();
      input.focus({ preventScroll: true });
      input.select();
    },
    refresh: draw,
  };
}

/** Whether a key press is meant for the thing that has the focus. */
function isTyping(el: Element | null): boolean {
  return (
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLInputElement ||
    (el instanceof HTMLElement && el.isContentEditable)
  );
}

/**
 * Typing anywhere on the page goes into the search, first letter included, because the box has the
 * focus before the browser writes the letter. "/" and Ctrl+K open it empty.
 */
export function typeToSearch(target: () => { open(): void }): void {
  addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing) return;
    const altGr = e.getModifierState("AltGraph");
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      target().open();
      return;
    }
    if (isTyping(document.activeElement) || e.metaKey || ((e.ctrlKey || e.altKey) && !altGr)) return;
    if (e.key === "/") {
      e.preventDefault();
      target().open();
    } else if (/^[\p{L}\p{N}]$/u.test(e.key)) {
      target().open();
    }
  });
}
