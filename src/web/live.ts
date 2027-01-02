import { nextDueSec, retryDelaySec } from "../shared/freshness.ts";
import { failedRequests, fetchLatest } from "./firestore-client.ts";
import type { LatestDocPayload, LeagueKey } from "./types.ts";
import { keepUpdated } from "./update.ts";

const TICK_MS = 30_000;
/**
 * The first request after a sleep may never be answered, and the page has prices to show meanwhile.
 * Tries after that one get the normal time, for connections that are only slow.
 */
const FIRST_TIMEOUT_MS = 10_000;

/**
 * Keeps an open page current: `onTick` every half minute for the header, `onNew` when newer prices
 * arrive. Asks the server only while the tab is visible and only once new prices can exist. A page
 * that could not load its prices tries again by itself, for example when it was open before the network.
 * After a failed request the next try comes within seconds. It also brings the page a newer version of
 * the site, see `keepUpdated`.
 */
export function keepFresh(opts: {
  current: () => { league: LeagueKey; data: LatestDocPayload } | null;
  onTick: () => void;
  onNew: (data: LatestDocPayload) => void;
  /** Whether the prices of the page could not be loaded, and how to try that again. */
  failed: () => boolean;
  retry: () => void;
  /** Whether the page holds something that a reload would lose, apart from text in a search box. */
  busy?: () => boolean;
}): void {
  keepUpdated(opts.busy ?? (() => false));
  let busy = false;
  let checkedMs = Date.now();
  const check = async (): Promise<void> => {
    if (document.hidden) return;
    checkedMs = Date.now();
    opts.onTick();
    if (opts.failed()) {
      opts.retry();
      return;
    }
    const cur = opts.current();
    if (!cur || busy || Date.now() / 1000 < nextDueSec(cur.data.hourId)) return;
    busy = true;
    try {
      const first = failedRequests().count === 0;
      const next = await fetchLatest(cur.league, false, first ? FIRST_TIMEOUT_MS : undefined);
      const still = opts.current();
      if (still && still.league === cur.league && next.hourId > still.data.hourId) opts.onNew(next);
      else opts.onTick();
    } catch {
      // Offline or a server hiccup: keep showing what is there and try again shortly.
      opts.onTick();
    } finally {
      busy = false;
    }
  };
  window.setInterval(() => {
    const { count, lastMs } = failedRequests();
    const wait = count > 0 ? retryDelaySec(count) * 1000 : TICK_MS;
    // Either way, because a clock that was ahead and is set right goes back.
    if (Math.abs(Date.now() - Math.max(checkedMs, lastMs)) >= wait) void check();
  }, 1000);
  // Waking up, coming back to the tab or the window, and getting the network back do not wait for a tick.
  document.addEventListener("visibilitychange", () => void check());
  for (const type of ["pageshow", "focus", "online"]) window.addEventListener(type, () => void check());
}
