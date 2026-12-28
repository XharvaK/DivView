const KEY = "divview_recent";
const KEEP = 6;

/** Items looked at lately, newest first. */
export function recent(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

export function rememberItem(slug: string): void {
  try {
    localStorage.setItem(KEY, JSON.stringify([slug, ...recent().filter((s) => s !== slug)].slice(0, KEEP)));
  } catch {
    // Not remembered, nothing else depends on it.
  }
}
