import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { priceListId, priceListText } from "../shared/price-list.ts";
import { computeLeagueSeriesWithSeed, getTrustThresholds } from "../shared/pricing.ts";
import {
  PAIR_DIV_CHAOS_ID,
  type HourLeagueSnapshot,
  type RawHourResponse,
  type RawMarketRecord,
} from "../shared/types.ts";
import { checkStoredData } from "./check-data.ts";
import { GGG_BASE_URL, ITEMS_OUT_PATH, LEAGUES, RAW_GGG_DIR } from "./config.ts";
import { fetchCachedJson } from "./http.ts";
import {
  ALL_CATEGORIES,
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  encodeGz,
  filterLeagueMarkets,
  itemDocSlug,
  leagueSlug,
  roundSig,
  utcDay,
  utcMonth,
  validateHourResponse,
  type CollectorGapNote,
  type DailyItemPayload,
  type DailyTuple,
  type HistoryMonthPayload,
  type HourTuple,
  type ItemCategory,
  type ItemMeta,
  type TodayCategoryPayload,
} from "./schema.ts";
import {
  buildDailyStatePayload,
  commitOps,
  createIoCounter,
  dayEndHourId,
  keepDirectMarketsOnly,
  type StateMetaPayload,
  type StoreWriteOp,
} from "./store.ts";

const DEFAULT_START_HOUR = 1797022800; // 2026-12-11T21:00:00Z (SC league start)

function parseArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1]!;
}

function hasFlag(flag: string): boolean {
  return process.argv.includes(flag);
}

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

function buildDailyTuple(dayUtc: string, hoursMap: Record<string, HourTuple>): DailyTuple | null {
  let priceSum = 0;
  let priceCount = 0;
  let volSum = 0;
  let unitSum = 0;
  let solidHours = 0;
  let gapHours = 0;
  for (const t of Object.values(hoursMap)) {
    const [p, vDiv, u, trust] = t;
    if (p !== null && Number.isFinite(p) && p > 0) {
      priceSum += p;
      priceCount++;
    }
    volSum += vDiv;
    unitSum += u;
    if (trust === 2) solidHours++;
    else if (trust === 0) gapHours++;
  }
  const avgPrice = priceCount > 0 ? roundSig(priceSum / priceCount, 5) : null;
  return [
    dayUtc,
    avgPrice,
    Number(volSum.toFixed(2)),
    Math.round(unitSum),
    solidHours,
    gapHours,
  ];
}

function computeStabilitySummary(series: readonly HourLeagueSnapshot[]): {
  buckets: Array<{ label: string; n: number; medPct: number | null; p90Pct: number | null; over2xPct: number }>;
} {
  const defs: Array<{ label: string; min: number; max: number }> = [
    { label: "5-10 Div/h", min: 5, max: 10 },
    { label: "10-25 Div/h", min: 10, max: 25 },
    { label: "25-60 Div/h", min: 25, max: 60 },
    { label: "60+ Div/h", min: 60, max: Infinity },
  ];
  const samples = new Map<string, number[]>(defs.map((d) => [d.label, []]));

  for (let i = 1; i < series.length; i++) {
    const prev = series[i - 1]!;
    const curr = series[i]!;
    if (curr.hourId - prev.hourId !== 3600) continue;
    for (const [id, it] of Object.entries(curr.items)) {
      const pIt = prev.items[id];
      if (!pIt || it.priceInExalted === null || pIt.priceInExalted === null) continue;
      if (it.priceInExalted <= 0 || pIt.priceInExalted <= 0) continue;
      if (it.sourceAnchor !== pIt.sourceAnchor) continue;
      const v = it.volumeInDivine ?? 0;
      const pct = Math.abs(it.priceInExalted / pIt.priceInExalted - 1) * 100;
      for (const d of defs) {
        if (v >= d.min && v < d.max) {
          samples.get(d.label)!.push(pct);
          break;
        }
      }
    }
  }

  return {
    buckets: defs.map((d) => {
      const arr = samples.get(d.label)!.sort((a, b) => a - b);
      const med = quantile(arr, 0.5);
      const p90 = quantile(arr, 0.9);
      const over2x = arr.length > 0 ? (arr.filter((x) => x > 100).length / arr.length) * 100 : 0;
      return {
        label: d.label,
        n: arr.length,
        medPct: med !== null ? Number(med.toFixed(1)) : null,
        p90Pct: p90 !== null ? Number(p90.toFixed(1)) : null,
        over2xPct: Number(over2x.toFixed(1)),
      };
    }),
  };
}

async function main(): Promise<void> {
  const tStart = Date.now();
  const dryRun = hasFlag("--dry-run");
  const skipDownload = hasFlag("--skip-download");
  const useEmulator = hasFlag("--emulator") || Boolean(process.env["FIRESTORE_EMULATOR_HOST"]);
  const verifyAfter = hasFlag("--verify");
  const startArg = parseArgValue("--start");
  const endArg = parseArgValue("--end");
  const projectId =
    parseArgValue("--project") ||
    process.env["FIREBASE_PROJECT_ID"] ||
    process.env["GOOGLE_CLOUD_PROJECT"] ||
    "demo-divview";

  const startHour = startArg ? Number(startArg) : DEFAULT_START_HOUR;
  const maxCandidateHour = endArg
    ? Number(endArg)
    : Math.floor(Date.now() / 3_600_000) * 3600 - 3600;

  if (!Number.isFinite(startHour) || !Number.isFinite(maxCandidateHour) || endHourInvalid(startHour, maxCandidateHour)) {
    throw new Error(`Invalid hour range: start=${startHour}, end=${maxCandidateHour}`);
  }

  const candidateHours: number[] = [];
  for (let h = startHour; h <= maxCandidateHour; h += 3600) {
    candidateHours.push(h);
  }

  console.log(
    `Backfill range: ${new Date(startHour * 1000).toISOString()} -> ${new Date(maxCandidateHour * 1000).toISOString()} (${candidateHours.length} candidate hours)`,
  );

  // Step 1: Download missing hours into data/raw/ggg/{h}.json (max 2 concurrent via fetchCachedJson semaphore).
  let cachedCount = 0;
  let downloadedCount = 0;
  let downloadedBytes = 0;
  let totalDiskBytes = 0;
  const validHours: number[] = [];
  const gapNotes: CollectorGapNote[] = [];
  const nowIso = new Date().toISOString();

  // Discover existing cached files first so we can report progress cleanly.
  const toFetch: number[] = [];
  for (const h of candidateHours) {
    const filePath = path.join(RAW_GGG_DIR, `${h}.json`);
    if (existsSync(filePath)) {
      cachedCount++;
      validHours.push(h);
      totalDiskBytes += (await stat(filePath)).size;
    } else if (!skipDownload) {
      toFetch.push(h);
    }
  }

  if (!skipDownload && toFetch.length > 0) {
    console.log(`Downloading ${toFetch.length} missing hours (sequential, >=1s apart, ${cachedCount} already cached)...`);
    let fetchedIdx = 0;
    for (const h of toFetch) {
      fetchedIdx++;
      const url = `${GGG_BASE_URL}/${h}`;
      const cachePath = path.join(RAW_GGG_DIR, `${h}.json`);
      const res = await fetchCachedJson<RawHourResponse>(url, cachePath, { allow404: true });
      let r: { h: number; ok: true; bytes: number } | { h: number; ok: false; reason: string; bytes: number };
      if (res.data === null) {
        r = { h, ok: false, reason: "missing_404", bytes: 0 };
      } else {
        const bytes = existsSync(cachePath) ? (await stat(cachePath)).size : 0;
        if (Number(res.data.next_change_id) === h) {
          r = { h, ok: false, reason: "end_of_stream", bytes };
        } else {
          r = { h, ok: true, bytes };
        }
      }

      if (r.ok) {
        downloadedCount++;
        downloadedBytes += r.bytes;
        totalDiskBytes += r.bytes;
        validHours.push(r.h);
      } else if (r.h < maxCandidateHour - 3600) {
        gapNotes.push({
          hourId: r.h,
          reason: r.reason,
          firstSeenUtc: nowIso,
          lastRetryUtc: nowIso,
          attempts: 1,
        });
      } else {
        console.log(`Trailing hour ${r.h} (${new Date(r.h * 1000).toISOString()}) returned ${r.reason}; skipping.`);
      }

      if (fetchedIdx % 20 === 0 || fetchedIdx === toFetch.length) {
        console.log(
          `  progress: ${fetchedIdx}/${toFetch.length} fetched (${downloadedCount} new, ${(downloadedBytes / 1_048_576).toFixed(1)} MB)`,
        );
      }
    }
  }

  validHours.sort((a, b) => a - b);
  if (validHours.length === 0) {
    throw new Error("No valid cached hours found.");
  }
  const latestHour = validHours[validHours.length - 1]!;
  const latestDay = utcDay(latestHour);
  const previousCompleteDay = utcDay(latestHour - 24 * 3600);

  // Filter out trailing gap notes after latest valid hour.
  const activeGaps = gapNotes.filter((g) => g.hourId < latestHour);

  // Step 2: Load and filter raw hours immediately to keep memory low (~60 MB instead of ~1.6 GB).
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;
  const perLeagueHours = new Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>();
  for (const league of LEAGUES) {
    perLeagueHours.set(league, []);
  }

  const invalidHours: number[] = [];
  for (const h of validHours) {
    const filePath = path.join(RAW_GGG_DIR, `${h}.json`);
    const raw = JSON.parse(await readFile(filePath, "utf8")) as unknown;
    const check = validateHourResponse(h, raw, LEAGUES);
    if (!check.ok) {
      invalidHours.push(h);
      activeGaps.push({
        hourId: h,
        reason: check.reason,
        firstSeenUtc: nowIso,
        lastRetryUtc: nowIso,
        attempts: 1,
      });
      continue;
    }
    for (const league of LEAGUES) {
      const markets = keepDirectMarketsOnly(filterLeagueMarkets(check.data.markets, league));
      perLeagueHours.get(league)!.push({ hourId: h, markets });
    }
  }

  const ops: StoreWriteOp[] = [];
  const counts = { history: 0, daily: 0, today: 0, state_hours: 0, latest: 0, meta: 1 };
  const nowMs = Date.now();

  for (const league of LEAGUES) {
    const lSlug = leagueSlug(league);
    const input = perLeagueHours.get(league)!;
    if (input.length === 0) continue;

    const nonEmpty = input.filter((x) => x.markets.length > 0);
    if (nonEmpty.length === 0) continue;

    const { snapshots: series, state: endSeed } = computeLeagueSeriesWithSeed(
      nonEmpty,
      league,
      getTrustThresholds(league),
    );
    const stability = computeStabilitySummary(series);
    console.log(`Stability [${league}] (${series.length} hours):`);
    for (const b of stability.buckets) {
      console.log(
        `  ${b.label}: n=${b.n}, med=${b.medPct ?? "n/a"}%, p90=${b.p90Pct ?? "n/a"}%, >2x=${b.over2xPct}%`,
      );
    }

    // Group all hourly tuples in memory by itemId -> month -> { hourId: HourTuple }
    const historyByItemMonth = new Map<string, Map<string, Record<string, HourTuple>>>();
    const dailyByItemDay = new Map<string, Map<string, Record<string, HourTuple>>>();
    const todayByCat = new Map<ItemCategory, TodayCategoryPayload>();

    const pushTuple = (itemId: string, hourId: number, tuple: HourTuple, cat: ItemCategory) => {
      const month = utcMonth(hourId);
      let mMap = historyByItemMonth.get(itemId);
      if (!mMap) {
        mMap = new Map();
        historyByItemMonth.set(itemId, mMap);
      }
      let hObj = mMap.get(month);
      if (!hObj) {
        hObj = {};
        mMap.set(month, hObj);
      }
      hObj[String(hourId)] = tuple;

      const day = utcDay(hourId);
      let dMap = dailyByItemDay.get(itemId);
      if (!dMap) {
        dMap = new Map();
        dailyByItemDay.set(itemId, dMap);
      }
      let dhObj = dMap.get(day);
      if (!dhObj) {
        dhObj = {};
        dMap.set(day, dhObj);
      }
      dhObj[String(hourId)] = tuple;

      if (day === latestDay) {
        let tDoc = todayByCat.get(cat);
        if (!tDoc) {
          tDoc = { dayUtc: latestDay, league, category: cat, items: {} };
          todayByCat.set(cat, tDoc);
        }
        const tMap = tDoc.items[itemId] ?? {};
        tMap[String(hourId)] = tuple;
        tDoc.items[itemId] = tMap;
      }
    };

    for (const snap of series) {
      const ids = new Set<string>([...Object.keys(snap.items), ...Object.keys(snap.gaps)]);
      for (const id of ids) {
        const tuple = buildHourTupleForItem(snap, id);
        if (!tuple) continue;
        const cat = classifyCategory(id, itemsMeta[id]?.itemClass);
        pushTuple(id, snap.hourId, tuple, cat);
      }
      const divC = snap.anchors.divineInChaos;
      if (divC && divC.priceInAnchor > 0) {
        const tuple: HourTuple = [
          roundSig(divC.priceInAnchor, 5),
          Number(divC.itemVolume.toFixed(2)),
          divC.itemVolume,
          2,
          1,
          0,
        ];
        pushTuple(PAIR_DIV_CHAOS_ID, snap.hourId, tuple, "currency");
      }
    }

    // Build history ops (one write per item per month).
    for (const [itemId, mMap] of historyByItemMonth) {
      const iSlug = itemDocSlug(itemId);
      for (const [month, hours] of mMap) {
        const payload: HistoryMonthPayload = { month, league, itemId, hours };
        ops.push({
          refPath: `history/${lSlug}_${iSlug}_${month}`,
          data: {
            month,
            league,
            itemId,
            updatedAtMs: nowMs,
            payloadGz: encodeGz(payload),
          },
        });
        counts.history++;
      }
    }

    // Build daily ops (one write per item).
    for (const [itemId, dMap] of dailyByItemDay) {
      const iSlug = itemDocSlug(itemId);
      const days: Record<string, DailyTuple> = {};
      for (const [dayUtc, hoursObj] of [...dMap.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
        const t = buildDailyTuple(dayUtc, hoursObj);
        if (t) days[dayUtc] = t;
      }
      const payload: DailyItemPayload = { league, itemId, days };
      ops.push({
        refPath: `daily/${lSlug}_${iSlug}`,
        data: {
          league,
          itemId,
          updatedAtMs: nowMs,
          payloadGz: encodeGz(payload),
        },
      });
      counts.daily++;
    }

    // Build today ops (latest UTC day only).
    for (const cat of ALL_CATEGORIES) {
      const tDoc = todayByCat.get(cat);
      if (!tDoc) continue;
      ops.push({
        refPath: `today/${lSlug}_${cat}`,
        data: {
          dayUtc: latestDay,
          league,
          category: cat,
          updatedAtMs: nowMs,
          payloadGz: encodeGz(tDoc),
        },
      });
      counts.today++;
    }

    // Trailing 8 UTC days as daily state docs + seed meta so live hourly runs have full 168h window.
    const cutoffDay = utcDay(latestHour - 7 * 24 * 3600);
    const trailingByDay = new Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>();
    for (const row of nonEmpty) {
      const d = utcDay(row.hourId);
      if (d < cutoffDay) continue;
      const list = trailingByDay.get(d) ?? [];
      list.push(row);
      trailingByDay.set(d, list);
    }
    for (const [dayUtc, rows] of [...trailingByDay.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
      const dailyState = buildDailyStatePayload(dayUtc, rows);
      ops.push({
        refPath: `state_hours/${lSlug}_day_${dayUtc}`,
        data: {
          dayUtc,
          hourId: dayEndHourId(dayUtc),
          league,
          updatedAtMs: nowMs,
          payloadGz: encodeGz(dailyState),
        },
      });
      counts.state_hours++;
    }

    const prevState =
      nonEmpty.length >= 2
        ? computeLeagueSeriesWithSeed(nonEmpty.slice(0, -1), league, getTrustThresholds(league)).state
        : null;
    const stateMeta: StateMetaPayload = {
      curr: { hourId: latestHour, seed: endSeed },
      prev: prevState ? { hourId: nonEmpty[nonEmpty.length - 2]!.hourId, seed: prevState } : null,
    };
    ops.push({
      refPath: `state_hours/${lSlug}_meta`,
      data: {
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(stateMeta),
      },
    });
    counts.state_hours++;

    // Latest doc built from trailing 48 snapshots (plus plain-text price list for AI assistants).
    const latestPayload = buildLatestPayload(series.slice(-48), itemsMeta, null);
    ops.push({
      refPath: `latest/${lSlug}`,
      data: {
        hourId: latestHour,
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(latestPayload),
      },
    });
    counts.latest++;
    ops.push({
      refPath: `latest/${priceListId(lSlug)}`,
      data: {
        hourId: latestHour,
        league,
        updatedAtMs: nowMs,
        text: priceListText(latestPayload),
      },
    });
    counts.latest++;
  }

  ops.push({
    refPath: "meta/collector",
    data: {
      lastFinishedHour: latestHour,
      lastFlushedDay: previousCompleteDay < latestDay ? previousCompleteDay : null,
      lastRunUtc: new Date(nowMs).toISOString(),
      lastError: null,
      gaps: activeGaps,
      lockOwner: null,
      lockExpiresAtMs: null,
    },
  });

  const totalWrites = ops.length;
  console.log("Backfill plan summary:");
  console.log(`  Valid hours: ${validHours.length - invalidHours.length} (cached=${cachedCount}, downloaded=${downloadedCount}, invalid=${invalidHours.length}, gaps=${activeGaps.length})`);
  console.log(`  Raw cache on disk: ${(totalDiskBytes / 1_048_576).toFixed(1)} MB (new download: ${(downloadedBytes / 1_048_576).toFixed(1)} MB)`);
  console.log(`  Firestore writes (single-pass in memory): ${totalWrites}`, counts);

  if (dryRun) {
    console.log("Dry run: no Firestore writes performed.");
    return;
  }

  if (useEmulator) {
    process.env["FIRESTORE_EMULATOR_HOST"] = process.env["FIRESTORE_EMULATOR_HOST"] ?? "127.0.0.1:8080";
  }
  if (getApps().length === 0) {
    initializeApp({ projectId });
  }
  const db = getFirestore();
  const io = createIoCounter();
  await commitOps(db, ops, io);

  const elapsedSec = ((Date.now() - tStart) / 1000).toFixed(1);
  console.log(`Backfill committed to ${useEmulator ? "emulator" : "Firestore"} (${projectId}) in ${elapsedSec}s:`, io);

  if (verifyAfter) {
    const report = await checkStoredData(db);
    console.log("Integrity check:", report);
    if (!report.ok) {
      process.exitCode = 1;
    }
  }
}

function endHourInvalid(a: number, b: number): boolean {
  return b < a;
}

await main();
