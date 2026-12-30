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
