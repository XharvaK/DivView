/**
 * The collector runs about every 20 minutes at no fixed minute, so new prices can be out one minute
 * after an hour closes. Nothing newer can exist before then.
 */
export const PUBLISH_DELAY_SEC = 60;

/** Unix seconds when prices newer than `hourId` can first appear. */
export function nextDueSec(hourId: number): number {
  return hourId + 2 * 3600 + PUBLISH_DELAY_SEC;
}

/**
 * Until when a downloaded `latest` document may be reused. While its successor cannot exist yet there
 * is nothing to ask for. After that, look again every 2 minutes, or every 10 once it is hours late.
 */
export function latestValidUntilSec(hourId: number, fetchedAtSec: number): number {
  const due = nextDueSec(hourId);
  const wait = fetchedAtSec - due > 3 * 3600 ? 600 : 120;
  return Math.max(due, fetchedAtSec + wait);
}

export function isLate(hourId: number, nowSec: number): boolean {
  return nowSec - (hourId + 3600) > 3 * 3600;
}

/**
 * Whether a saved copy of `latest` will do instead of asking the server. `firstLook`: the page was just
 * opened and has no answer of its own yet.
 */
export function canReuseLatest(hourId: number, fetchedAtSec: number, nowSec: number, firstLook: boolean): boolean {
  // Saved while the computer's clock was ahead. It would count as new until that time really comes.
  if (!(fetchedAtSec <= nowSec)) return false;
  // Opening the page again has to help when prices look old, whatever is wrong with the copy.
  if (firstLook && isLate(hourId, nowSec)) return false;
  return nowSec < latestValidUntilSec(hourId, fetchedAtSec);
}

/** What asking the server for `latest` has led to so far. */
export interface LatestCheck {
  /** Unix seconds of the last answer, 0 before the first one. */
  answeredSec: number;
  /** Requests that failed since then. */
  failures: number;
}

/** Longer than the 10 minutes between two questions when prices are hours late, plus a slow answer. */
const ANSWER_COUNTS_SEC = 15 * 60;

/**
 * What to say about prices that look old. A tab that slept has old prices because it did not ask, so
 * only a recent answer can tell that there are no new ones.
 */
export function oldPricesNote(
  hourId: number,
  check: LatestCheck,
  nowSec: number,
): "none" | "checking" | "offline" | "late" {
  if (!isLate(hourId, nowSec)) return "none";
  if (Math.abs(nowSec - check.answeredSec) <= ANSWER_COUNTS_SEC) return "late";
  // The first request after waking up often fails, because the network is not back yet.
  return check.failures >= 2 ? "offline" : "checking";
}

/** Seconds from a failed request to the next one: 5, 10, 20, then always 30. */
export function retryDelaySec(failures: number): number {
  return Math.min(30, 5 * 2 ** (Math.max(1, failures) - 1));
}
