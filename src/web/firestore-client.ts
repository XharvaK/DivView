import { canReuseLatest, type LatestCheck } from "../shared/freshness.ts";
import { FLAG_MULTI_MARKET, isOrbId } from "../shared/units.ts";
import {
  LEAGUE_CONFIG,
  type CategoryName,
  type HistoryMonthPayload,
  type LatestDocPayload,
  type LeagueKey,
  type TodayCategoryPayload,
} from "./types.ts";

const PROJECT_ID = import.meta.env.VITE_FIREBASE_PROJECT_ID || "divview-poe2";
const EMULATOR_HOST = import.meta.env.VITE_FIRESTORE_EMULATOR_HOST || "";

function docUrl(path: string): string {
  const base = EMULATOR_HOST
    ? `http://${EMULATOR_HOST.replace(/^https?:\/\//, "")}`
    : "https://firestore.googleapis.com";
  return `${base}/v1/projects/${PROJECT_ID}/databases/(default)/documents/${path}`;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function gunzipJson<T>(bytes: Uint8Array): Promise<T> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  const text = await new Response(stream).text();
  return JSON.parse(text) as T;
}

const CACHE_PREFIX = "dv2_";

/** `tag` names the state of the data a copy belongs to. A copy with another tag is never used. */
interface CacheEntry<T> {
  tag: string;
  data: T;
}

// Copies saved by the first version expired on the full hour, before new prices were published.
try {
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith("dv_")) localStorage.removeItem(key);
  }
} catch {
  // Storage can be blocked. The site works without it.
}

function cacheKeyFor(docPath: string): string {
  return `${CACHE_PREFIX}${PROJECT_ID}_${EMULATOR_HOST}_${docPath}`;
}

function readCache<T>(docPath: string): CacheEntry<T> | null {
  try {
    const raw = localStorage.getItem(cacheKeyFor(docPath));
    return raw ? (JSON.parse(raw) as CacheEntry<T>) : null;
  } catch {
    return null;
  }
}

function writeCache<T>(docPath: string, tag: string, data: T): void {
  const value = JSON.stringify({ tag, data });
  try {
    localStorage.setItem(cacheKeyFor(docPath), value);
  } catch {
    // Storage is full: drop every saved price copy once and try again.
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(CACHE_PREFIX)) localStorage.removeItem(key);
      }
      localStorage.setItem(cacheKeyFor(docPath), value);
    } catch {
      // Works without a saved copy.
    }
  }
}

/** A request the computer slept through may never be answered. Give up, so that the next one can start. */
const TIMEOUT_MS = 30_000;

async function fetchPayload<T>(docPath: string, timeoutMs = TIMEOUT_MS): Promise<T | null> {
  // Without "no-store", a tab that the browser brings back after a restart gets the answer from the
  // browser's own cache, however old it is. The copies in localStorage know how long they are valid.
  const res = await fetch(docUrl(docPath), { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} loading ${docPath}`);
  }

  const json = (await res.json()) as {
    fields?: {
      payloadGz?: { bytesValue?: string };
      payload?: { stringValue?: string };
    };
  };
  const b64 = json.fields?.payloadGz?.bytesValue;
  if (typeof b64 === "string" && b64.length > 0) {
    return gunzipJson<T>(base64ToBytes(b64));
  }
  if (typeof json.fields?.payload?.stringValue === "string") {
    return JSON.parse(json.fields.payload.stringValue) as T;
  }
  return null;
}

async function fetchTagged<T>(docPath: string, tag: string): Promise<T | null> {
  const hit = readCache<T>(docPath);
  if (hit && hit.tag === tag) return hit.data;
  const data = await fetchPayload<T>(docPath);
  if (data !== null) writeCache(docPath, tag, data);
  return data;
}

const answeredSec: Record<LeagueKey, number> = { sc: 0, hc: 0 };
let failures = 0;
let failedAtMs = 0;

/** How asking for the newest prices has gone, for the note in the header and for the next try. */
export function latestCheck(league: LeagueKey): LatestCheck {
  return { answeredSec: answeredSec[league], failures };
}

/** Failed requests in a row, in any league, and when the last one failed. */
export function failedRequests(): { count: number; lastMs: number } {
  return { count: failures, lastMs: failedAtMs };
}

export async function fetchLatest(
  league: LeagueKey,
  bypassCache = false,
  timeoutMs = TIMEOUT_MS,
): Promise<LatestDocPayload> {
  const path = `latest/${LEAGUE_CONFIG[league].slug}`;
  const nowSec = Date.now() / 1000;
  if (!bypassCache) {
    const hit = readCache<LatestDocPayload>(path);
    if (hit && canReuseLatest(hit.data.hourId, Number(hit.tag), nowSec, answeredSec[league] === 0)) {
      answeredSec[league] = Number(hit.tag);
      return hit.data;
    }
  }
  let data: LatestDocPayload | null;
  try {
    data = await fetchPayload<LatestDocPayload>(path, timeoutMs);
    if (!data) throw new Error("No price data yet.");
  } catch (err) {
    failures++;
    failedAtMs = Date.now();
    throw err;
  }
  failures = 0;
  answeredSec[league] = nowSec;
  writeCache(path, String(Math.floor(nowSec)), data);
  return data;
}

/** Hours of the current UTC day, for every item in one category. */
export async function fetchTodayCategory(
  league: LeagueKey,
  category: CategoryName,
  latestHourId: number,
): Promise<TodayCategoryPayload | null> {
  return fetchTagged<TodayCategoryPayload>(
    `today/${LEAGUE_CONFIG[league].slug}_${category}`,
    String(latestHourId),
  );
}

/**
 * One month of finished days. The running month gains a day right before the first prices of a new
 * UTC day are published, so a saved copy belongs to the UTC day of the newest prices.
 */
function closedCacheTag(data: HistoryMonthPayload, latestDay: string): string {
  // Orb pairs and empty histories keep their original format forever; item histories containing only
  // pre-backfill 6-tuples expire daily so a re-exported closed month refreshes automatically.
  if (isOrbId(data.itemId) || data.itemId.startsWith("Pair/")) return "closed";
  const tuples = Object.values(data.hours);
  if (tuples.length === 0) return "closed";
  const hasNew = tuples.some((t) => (t[5] & FLAG_MULTI_MARKET) !== 0 || t.length > 6);
  return hasNew ? "closed" : latestDay;
}

export async function fetchHistoryMonth(
  league: LeagueKey,
  itemSlug: string,
  month: string,
  latestHourId: number,
): Promise<HistoryMonthPayload | null> {
  const slug = LEAGUE_CONFIG[league].slug;
  const latestDay = new Date(latestHourId * 1000).toISOString().slice(0, 10);
  const path = `history/${slug}_${itemSlug}_${month}`;
  const closed = month < latestDay.slice(0, 7);
  if (!closed) return fetchTagged<HistoryMonthPayload>(path, latestDay);

  const hit = readCache<HistoryMonthPayload>(path);
  if (hit && (hit.tag === "closed" || hit.tag === latestDay)) return hit.data;
  // Closed months are published as static files on the 2nd. Until then they are in Firestore.
  try {
    const staticRes = await fetch(`/history/${slug}/${month}/${itemSlug}.json`);
    if (staticRes.ok) {
      const data = (await staticRes.json()) as HistoryMonthPayload;
      writeCache(path, closedCacheTag(data, latestDay), data);
      return data;
    }
  } catch {
    // Fall back to Firestore below.
  }
  const data = await fetchPayload<HistoryMonthPayload>(path);
  if (data !== null) writeCache(path, closedCacheTag(data, latestDay), data);
  return data;
}
