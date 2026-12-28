import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { isPrivateLeague } from "../shared/pricing.ts";
import type { RawHourResponse } from "../shared/types.ts";
import {
  GGG_BASE_URL,
  LEAGUES,
  PHASE1_META_PATH,
  POENINJA_BASE_URL,
  RAW_GGG_DIR,
  RAW_POENINJA_DIR,
} from "./config.ts";
import { ensureParentDir, fetchCachedJson, fetchWithRetry } from "./http.ts";

interface LeagueBoundary {
  league: string;
  firstMarketHour: number | null;
  firstMarketHourUtc: string | null;
  firstTradedHour: number | null;
  firstTradedHourUtc: string | null;
}

function hourIso(hourId: number): string {
  return new Date(hourId * 1000).toISOString();
}

function gggCachePath(hourId: number): string {
  return path.join(RAW_GGG_DIR, `${hourId}.json`);
}

function isFinishedResponse(hourId: number, data: RawHourResponse | null): data is RawHourResponse {
  if (!data || !Array.isArray(data.markets)) return false;
  const nextId = Number(data.next_change_id);
  return Number.isFinite(nextId) && nextId !== hourId;
}

async function fetchHour(hourId: number): Promise<RawHourResponse | null> {
  const cachePath = gggCachePath(hourId);
  if (existsSync(cachePath)) {
    const data = JSON.parse(await readFile(cachePath, "utf8")) as RawHourResponse;
    if (isFinishedResponse(hourId, data)) {
      return data;
    }
  }

  const url = `${GGG_BASE_URL}/${hourId}`;
  const res = await fetchWithRetry(url, { allow404: true });
  if (res.status === 404 || res.text === null) {
    return null;
  }

  const data = JSON.parse(res.text) as RawHourResponse;
  const reportedNext = data.next_change_id;
  if (!isFinishedResponse(hourId, data)) {
    console.log(`Hour ${hourId} (${hourIso(hourId)}) reported end-of-stream (next_change_id=${reportedNext})`);
    return null;
  }

  await ensureParentDir(cachePath);
  await writeFile(cachePath, res.text, "utf8");
  return data;
}

async function findLatestFinishedHour(): Promise<number> {
  const floorHour = Math.floor(Date.now() / 1000 / 3600) * 3600;
  for (let offset = 0; offset <= 12; offset++) {
    const candidate = floorHour - offset * 3600;
    const data = await fetchHour(candidate);
    if (data) {
      console.log(
        `Latest finished hour: ${candidate} (${hourIso(candidate)}), next_change_id=${data.next_change_id}, markets=${data.markets.length}`,
      );
      return candidate;
    }
    console.log(`Hour ${candidate} (${hourIso(candidate)}) not finished yet (404 or end-of-stream)`);
  }
  throw new Error("Could not find a finished hour in the last 12 hours");
}

function leagueStats(data: RawHourResponse, league: string): {
  marketCount: number;
  tradedVolumeCount: number;
} {
  let marketCount = 0;
  let tradedVolumeCount = 0;
  for (const m of data.markets) {
    if (m.league !== league) continue;
    marketCount++;
    const [a, b] = m.market_pair;
    const va = m.volume_traded[a] ?? 0;
    const vb = m.volume_traded[b] ?? 0;
    if (va > 0 && vb > 0) {
      tradedVolumeCount++;
    }
  }
  return { marketCount, tradedVolumeCount };
}

async function findLeagueStart(league: string, latestHour: number): Promise<LeagueBoundary> {
  let lo = Date.UTC(2026, 11, 9, 0, 0, 0) / 1000;
  let hi = Math.min(latestHour, Date.UTC(2026, 11, 13, 0, 0, 0) / 1000);

  let loData = await fetchHour(lo);
  let attempts = 0;
  while (loData && leagueStats(loData, league).marketCount > 0 && attempts < 7) {
    lo -= 24 * 3600;
    loData = await fetchHour(lo);
    attempts++;
  }
  if (!loData || leagueStats(loData, league).marketCount > 0) {
    return {
      league,
      firstMarketHour: null,
      firstMarketHourUtc: null,
      firstTradedHour: null,
      firstTradedHourUtc: null,
    };
  }

  let hiData = await fetchHour(hi);
  attempts = 0;
  while ((!hiData || leagueStats(hiData, league).marketCount === 0) && hi < latestHour && attempts < 14) {
    hi = Math.min(latestHour, hi + 24 * 3600);
    hiData = await fetchHour(hi);
    attempts++;
  }
  if (!hiData || leagueStats(hiData, league).marketCount === 0) {
    console.warn(`League "${league}" not found at hi=${hi} (${hourIso(hi)})`);
    return {
      league,
      firstMarketHour: null,
      firstMarketHourUtc: null,
      firstTradedHour: null,
      firstTradedHourUtc: null,
    };
  }

  // Binary search in [lo, hi] (step 3600): invariant lo has 0 markets, hi has >0 markets.
  let left = lo;
  let right = hi;
  while (right - left > 3600) {
    const mid = left + Math.floor((right - left) / 7200) * 3600;
    const midData = await fetchHour(mid);
    const count = midData ? leagueStats(midData, league).marketCount : 0;
    if (count > 0) {
      right = mid;
    } else {
      left = mid;
    }
  }

  const firstMarketHour = right;
  let firstTradedHour: number | null = null;
  for (let h = firstMarketHour; h <= Math.min(latestHour, firstMarketHour + 12 * 3600); h += 3600) {
    const hData = await fetchHour(h);
    if (hData && leagueStats(hData, league).tradedVolumeCount > 0) {
      firstTradedHour = h;
      break;
    }
  }

  return {
    league,
    firstMarketHour,
    firstMarketHourUtc: hourIso(firstMarketHour),
    firstTradedHour,
    firstTradedHourUtc: firstTradedHour !== null ? hourIso(firstTradedHour) : null,
  };
}

async function fetchPoeNinjaOnce(): Promise<void> {
  const leaguesPath = path.join(RAW_POENINJA_DIR, "leagues.json");
  const leaguesMetaPath = path.join(RAW_POENINJA_DIR, "leagues.meta.json");
  const leaguesUrl = `${POENINJA_BASE_URL}/leagues`;

  const leaguesRes = await fetchCachedJson<unknown>(leaguesUrl, leaguesPath, {
    saveMetaPath: leaguesMetaPath,
    allow404: true,
  });
  console.log(
    `poe.ninja leagues: fromCache=${leaguesRes.fromCache}, status=${leaguesRes.meta?.status ?? "unknown"}`,
  );

  let leagueId = LEAGUES[0];
  if (Array.isArray(leaguesRes.data)) {
    const list = leaguesRes.data as Array<Record<string, unknown>>;
    const names = list.map((l) => ({
      id: l["id"],
      name: l["name"],
      url: l["url"],
    }));
    console.log("poe.ninja leagues entries:", JSON.stringify(names));
    const match = list.find(
      (l) => l["name"] === LEAGUES[0] || l["id"] === LEAGUES[0],
    );
    if (match && typeof match["id"] === "string") {
      leagueId = match["id"] as typeof leagueId;
    } else if (match && typeof match["name"] === "string") {
      leagueId = match["name"] as typeof leagueId;
    }
  } else if (leaguesRes.data && typeof leaguesRes.data === "object") {
    console.log(
      "poe.ninja leagues object keys:",
      Object.keys(leaguesRes.data as Record<string, unknown>),
    );
    const maybeArr = (leaguesRes.data as Record<string, unknown>)["leagues"];
    if (Array.isArray(maybeArr)) {
      const list = maybeArr as Array<Record<string, unknown>>;
      const match = list.find(
        (l) => l["name"] === LEAGUES[0] || l["id"] === LEAGUES[0],
      );
      if (match && typeof match["id"] === "string") {
        leagueId = match["id"] as typeof leagueId;
      }
    }
  }

  const currencyPath = path.join(RAW_POENINJA_DIR, "currency_sc.json");
  const currencyMetaPath = path.join(RAW_POENINJA_DIR, "currency_sc.meta.json");
  const currencyUrl = `${POENINJA_BASE_URL}/exchange/current/overview?league=${encodeURIComponent(leagueId)}&type=Currency`;
  const currencyRes = await fetchCachedJson<unknown>(currencyUrl, currencyPath, {
    saveMetaPath: currencyMetaPath,
    allow404: true,
  });
  console.log(
    `poe.ninja Currency overview (league=${leagueId}): fromCache=${currencyRes.fromCache}, status=${currencyRes.meta?.status ?? "unknown"}, headers=${JSON.stringify(currencyRes.meta?.headers ?? {})}`,
  );
}

async function main(): Promise<void> {
  const latestHour = await findLatestFinishedHour();
  const startHour48 = latestHour - 47 * 3600;
  const hourIds: number[] = [];
  for (let h = startHour48; h <= latestHour; h += 3600) {
    hourIds.push(h);
  }

  console.log(
    `Fetching 48 hours: ${startHour48} (${hourIso(startHour48)}) to ${latestHour} (${hourIso(latestHour)})`,
  );

  const results = await Promise.all(hourIds.map(async (id) => ({ id, data: await fetchHour(id) })));
  const missing = results.filter((r) => r.data === null).map((r) => r.id);
  if (missing.length > 0) {
    throw new Error(`Missing hours in 48h window: ${missing.join(", ")}`);
  }

  const latestRawText = await readFile(gggCachePath(latestHour), "utf8");
  const rawBytes = Buffer.byteLength(latestRawText, "utf8");
  const gzBytes = gzipSync(Buffer.from(latestRawText, "utf8")).length;
  const latestData = JSON.parse(latestRawText) as RawHourResponse;
  const observedLeagues = [
    ...new Set(latestData.markets.map((m) => m.league).filter((l) => !isPrivateLeague(l))),
  ].sort();

  console.log(
    `48/48 hours cached. Latest hour size: ${rawBytes} B unpacked, ${gzBytes} B gzip. Non-private leagues: ${observedLeagues.join(", ")}`,
  );

  const leagueStarts: LeagueBoundary[] = [];
  for (const league of LEAGUES) {
    const boundary = await findLeagueStart(league, latestHour);
    leagueStarts.push(boundary);
    console.log(
      `League start "${league}": firstMarket=${boundary.firstMarketHourUtc ?? "NOT FOUND"} (${boundary.firstMarketHour}), firstTraded=${boundary.firstTradedHourUtc ?? "NOT FOUND"} (${boundary.firstTradedHour})`,
    );
  }

  await ensureParentDir(PHASE1_META_PATH);
  await writeFile(
    PHASE1_META_PATH,
    JSON.stringify(
      {
        fetchedAtUtc: new Date().toISOString(),
        latestHour,
        latestHourUtc: hourIso(latestHour),
        startHour48,
        startHour48Utc: hourIso(startHour48),
        latestHourRawBytes: rawBytes,
        latestHourGzipBytes: gzBytes,
        observedLeagues,
        leagueStarts,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  await fetchPoeNinjaOnce();
}

await main();
