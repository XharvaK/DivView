import { nextDueSec } from "../shared/freshness.ts";
import { fetchLatest } from "./firestore-client.ts";
import type { LatestDocPayload, LeagueKey } from "./types.ts";

/**
 * Keeps an open page current: `onTick` every half minute for the header, `onNew` when newer prices
 * arrive. Asks the server only while the tab is visible and only once new prices can exist.
 */
export function keepFresh(opts: {
  current: () => { league: LeagueKey; data: LatestDocPayload } | null;
  onTick: () => void;
  onNew: (data: LatestDocPayload) => void;
}): void {
  let busy = false;
  const check = async (): Promise<void> => {
    if (document.hidden) return;
    opts.onTick();
    const cur = opts.current();
    if (!cur || busy || Date.now() / 1000 < nextDueSec(cur.data.hourId)) return;
    busy = true;
    try {
      const next = await fetchLatest(cur.league);
      const still = opts.current();
      if (still && still.league === cur.league && next.hourId > still.data.hourId) opts.onNew(next);
    } catch {
      // Offline or a server hiccup: keep showing what is there and try again on the next tick.
    } finally {
      busy = false;
    }
  };
  window.setInterval(() => void check(), 30_000);
  document.addEventListener("visibilitychange", () => void check());
}
