import {
  LEAGUE_CONFIG,
  type CategoryName,
  type DailyItemPayload,
  type HistoryMonthPayload,
  type LatestDocPayload,
  type LeagueKey,
  type TodayCategoryPayload,
} from "./types.ts";

const PROJECT_ID =
  (import.meta.env["VITE_FIREBASE_PROJECT_ID"] as string | undefined) || "demo-divview";
const EMULATOR_HOST =
  (import.meta.env["VITE_FIRESTORE_EMULATOR_HOST"] as string | undefined) || "";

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

function nextUtcHourMs(): number {
  const now = Date.now();
  return (Math.floor(now / 3_600_000) + 1) * 3_600_000;
}

interface CacheEntry<T> {
  expiresAtMs: number;
  data: T;
}

function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (Date.now() > parsed.expiresAtMs) {
      localStorage.removeItem(key);
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache<T>(key: string, data: T, expiresAtMs: number): void {
  try {
    localStorage.setItem(key, JSON.stringify({ expiresAtMs, data }));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

async function fetchFirestorePayload<T>(docPath: string, cacheTtlMs: number | null): Promise<T | null> {
  const cacheKey = `dv_${PROJECT_ID}_${EMULATOR_HOST}_${docPath}`;
  if (cacheTtlMs !== null) {
    const hit = readCache<T>(cacheKey);
    if (hit) return hit;
  }

  const res = await fetch(docUrl(docPath));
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
  let decoded: T | null = null;
  const b64 = json.fields?.payloadGz?.bytesValue;
  if (typeof b64 === "string" && b64.length > 0) {
    decoded = await gunzipJson<T>(base64ToBytes(b64));
  } else if (typeof json.fields?.payload?.stringValue === "string") {
    decoded = JSON.parse(json.fields.payload.stringValue) as T;
  }

  if (decoded !== null && cacheTtlMs !== null) {
    writeCache(cacheKey, decoded, cacheTtlMs);
  }
  return decoded;
}

export async function fetchLatest(league: LeagueKey, bypassCache = false): Promise<LatestDocPayload> {
  const slug = LEAGUE_CONFIG[league].slug;
  const data = await fetchFirestorePayload<LatestDocPayload>(
    `latest/${slug}`,
    bypassCache ? null : nextUtcHourMs(),
  );
  if (!data) {
    throw new Error("No price data yet.");
  }
  return data;
}

export async function fetchTodayCategory(
  league: LeagueKey,
  category: CategoryName,
): Promise<TodayCategoryPayload | null> {
  const slug = LEAGUE_CONFIG[league].slug;
  return fetchFirestorePayload<TodayCategoryPayload>(
    `today/${slug}_${category}`,
    nextUtcHourMs(),
  );
}

export async function fetchHistoryMonth(
  league: LeagueKey,
  itemSlug: string,
  month: string,
): Promise<HistoryMonthPayload | null> {
  const slug = LEAGUE_CONFIG[league].slug;
  const currentMonth = new Date().toISOString().slice(0, 7);
  if (month < currentMonth) {
    // Try immutable static archive on Hosting first.
    try {
      const staticRes = await fetch(`/history/${slug}/${month}/${itemSlug}.json`);
      if (staticRes.ok) {
        return (await staticRes.json()) as HistoryMonthPayload;
      }
    } catch {
      // Fall back to Firestore below.
    }
  }
  const ttl = month < currentMonth ? Date.now() + 30 * 86400_000 : nextUtcHourMs();
  return fetchFirestorePayload<HistoryMonthPayload>(
    `history/${slug}_${itemSlug}_${month}`,
    ttl,
  );
}

export async function fetchDaily(
  league: LeagueKey,
  itemSlug: string,
): Promise<DailyItemPayload | null> {
  const slug = LEAGUE_CONFIG[league].slug;
  return fetchFirestorePayload<DailyItemPayload>(
    `daily/${slug}_${itemSlug}`,
    Date.now() + 6 * 3600_000,
  );
}
