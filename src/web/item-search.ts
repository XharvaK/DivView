import { esc, iconHtml } from "./format.ts";
import type { CompactItemLatest } from "./types.ts";

export const SEARCH_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>';

/** Items with `query` in their name: names that start with it first, then the most traded. */
export function searchItems(items: readonly CompactItemLatest[], query: string): CompactItemLatest[] {
  const q = query.trim().toLowerCase();
  const rank = (n: string): number => (n.startsWith(q) ? 0 : n.includes(` ${q}`) ? 1 : 2);
  return items
    .filter((it) => it.n.toLowerCase().includes(q))
    .sort((a, b) => rank(a.n.toLowerCase()) - rank(b.n.toLowerCase()) || b.vDiv - a.vDiv);
}

let nextId = 0;

/** Search box with a list of matching items below it. Works with mouse, touch and arrow keys. */
export function mountItemSearch(
  host: HTMLElement,
  opts: {
    label: string;
    placeholder?: string;
    items: () => readonly CompactItemLatest[];
    onPick: (item: CompactItemLatest) => void;
  },
): HTMLInputElement {
  const listId = `item-search-${nextId++}`;
  host.classList.add("item-search");
  host.innerHTML = `<label class="find">${SEARCH_ICON}<input type="search" placeholder="${esc(opts.placeholder ?? opts.label)}" aria-label="${esc(opts.label)}" role="combobox" aria-expanded="false" aria-autocomplete="list" aria-controls="${listId}" autocomplete="off" spellcheck="false"></label><ul class="card hits" id="${listId}" role="listbox" hidden></ul>`;
  const input = host.querySelector("input")!;
  const list = host.querySelector("ul")!;
  let hits: CompactItemLatest[] = [];
  let active = 0;

  const close = (): void => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const mark = (): void => {
    [...list.children].forEach((li, i) => li.setAttribute("aria-selected", String(i === active)));
    if (hits.length > 0) input.setAttribute("aria-activedescendant", `${listId}-${active}`);
  };
  const draw = (): void => {
    const q = input.value.trim();
    if (!q) return close();
    hits = searchItems(opts.items(), q).slice(0, 8);
    active = 0;
    list.innerHTML =
      hits.length > 0
        ? hits.map((it, i) => `<li role="option" id="${listId}-${i}" data-i="${i}">${iconHtml(it.id)}<span>${esc(it.n)}</span></li>`).join("")
        : `<li class="none">Nothing with that name.</li>`;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    mark();
  };
  const pick = (i: number): void => {
    const it = hits[i];
    if (!it) return;
    input.value = "";
    close();
    opts.onPick(it);
  };

  input.addEventListener("input", draw);
  input.addEventListener("focus", draw);
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      input.value = "";
      close();
      return;
    }
    if (list.hidden || hits.length === 0) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
      mark();
    } else if (e.key === "Enter") {
      e.preventDefault();
      pick(active);
    }
  });
  // Keep focus in the box while a hit is pressed, so blur does not close the list before the click.
  list.addEventListener("pointerdown", (e) => e.preventDefault());
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("[data-i]");
    if (li) pick(Number(li.dataset["i"]));
  });
  return input;
}

/** "/" jumps to the given search box from anywhere on the page. */
export function focusOnSlash(input: HTMLInputElement): void {
  addEventListener("keydown", (e) => {
    const el = document.activeElement;
    if (e.key !== "/" || el instanceof HTMLInputElement) return;
    e.preventDefault();
    input.focus();
  });
}
