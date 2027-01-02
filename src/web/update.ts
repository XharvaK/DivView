import { VERSION_FILE, isOutdated, isVersioned } from "../shared/version.ts";

const ASK_EVERY_MS = 30 * 60_000;
const ASK_AGAIN_MS = 30_000;
/** So long without a hand on the page, and a reload disturbs nobody. */
const QUIET_MS = 5 * 60_000;
const RELOADED_KEY = "divview_reloaded_for";

/** The scripts and styles this page is made of, or none on the dev server. */
function ownFiles(): string[] {
  const refs = document.querySelectorAll<HTMLElement>("script[src], link[rel=stylesheet], link[rel=modulepreload]");
  return [...refs]
    .map((el) => new URL(el.getAttribute("src") ?? el.getAttribute("href")!, location.origin).pathname.slice(1))
    .filter(isVersioned);
}

/** A browser that starts again brings its tabs back from its cache, without asking for a newer page. */
function cameFromCache(): boolean {
  const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
  return nav?.transferSize === 0;
}

/** Text in a search box. Everything else that can be typed is up to the page. */
function isSearching(): boolean {
  return [...document.querySelectorAll<HTMLInputElement>("input[type=search]")].some((el) => el.value !== "");
}

/** Reloads for this version, but never twice, in case something on the way still serves the old page. */
function reloadFor(version: string): void {
  try {
    if (sessionStorage.getItem(RELOADED_KEY) === version) return;
    sessionStorage.setItem(RELOADED_KEY, version);
  } catch {
    return;
  }
  location.reload();
}

/**
 * A tab can stay open for weeks. Every half hour, and at once after a sleep, it asks for the deployed
 * version and reloads itself when that is another one. The address holds what is shown and how. It
 * waits while the page is in use, and while `busy` says that a reload would lose something.
 */
export function keepUpdated(busy: () => boolean): void {
  const own = ownFiles();
  if (own.length === 0) return;

  let askedMs = cameFromCache() ? 0 : Date.now();
  let waitMs = ASK_EVERY_MS;
  let asking = false;
  let newer: string | null = null;
  /** Last time anything was pressed, and last time the pointer moved or anything was pressed. */
  let pressedMs = 0;
  let activeMs = 0;
  // Either way, because a clock that was ahead and is set right goes back.
  const passed = (sinceMs: number, ms: number): boolean => Math.abs(Date.now() - sinceMs) >= ms;
  const isQuiet = (): boolean => passed(activeMs, QUIET_MS);

  const check = async (): Promise<void> => {
    if (newer !== null && isQuiet() && !busy() && !isSearching()) reloadFor(newer);
    if (document.hidden || asking || !passed(askedMs, waitMs)) return;
    asking = true;
    askedMs = Date.now();
    waitMs = ASK_EVERY_MS;
    // On the way back to the tab the mouse moves over the page. Only a press means it is in use again.
    const wasQuiet = isQuiet();
    try {
      const res = await fetch(`/${VERSION_FILE}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      const deployed: unknown = res.ok ? await res.json() : null;
      newer = isOutdated(own, deployed) ? JSON.stringify(deployed) : null;
      if (newer !== null && wasQuiet && pressedMs < askedMs && !busy() && !isSearching()) reloadFor(newer);
    } catch {
      waitMs = ASK_AGAIN_MS;
    } finally {
      asking = false;
    }
  };

  const listen = { capture: true, passive: true };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) {
    addEventListener(type, () => (pressedMs = activeMs = Date.now()), listen);
  }
  addEventListener("pointermove", () => (activeMs = Date.now()), listen);
  for (const type of ["pageshow", "focus", "online"]) addEventListener(type, () => void check());
  document.addEventListener("visibilitychange", () => void check());
  window.setInterval(() => void check(), 1000);
  void check();
}
