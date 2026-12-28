const KEY = "divview_favourites";

function read(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function favourites(): Set<string> {
  return new Set(read());
}

/** Adds or removes an item and returns whether it is a favourite now. */
function toggleFavourite(slug: string): boolean {
  const list = read();
  const on = !list.includes(slug);
  try {
    localStorage.setItem(KEY, JSON.stringify(on ? [...list, slug] : list.filter((s) => s !== slug)));
  } catch {
    return !on;
  }
  return on;
}

/** `inList`: hundreds of stars in a row must not all be stops for the Tab key. */
export function starHtml(slug: string, name: string, on: boolean, inList = false): string {
  return `<button type="button" class="star"${inList ? ` tabindex="-1"` : ""} data-fav="${slug}" aria-pressed="${on}" aria-label="Favourite: ${name}" title="${on ? "Remove from favourites" : "Keep at the top of the start page"}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.6 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8Z"/></svg></button>`;
}

/** Every star on the page works, and the same item shows the same star everywhere. */
export function watchStars(onChange?: (slug: string) => void): void {
  document.addEventListener("click", (e) => {
    const slug = (e.target as Element).closest<HTMLElement>("[data-fav]")?.dataset["fav"];
    if (!slug) return;
    const on = String(toggleFavourite(slug));
    for (const s of document.querySelectorAll(`[data-fav="${slug}"]`)) s.setAttribute("aria-pressed", on);
    onChange?.(slug);
  });
}
