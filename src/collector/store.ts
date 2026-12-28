import type { Firestore } from "firebase-admin/firestore";
import { computeLeagueSeries, getTrustThresholds } from "../shared/pricing.ts";
import { ANCHOR_IDS, ANCHOR_LIST, type AnchorId, type HourLeagueSnapshot, type RawMarketRecord } from "../shared/types.ts";
import {
  ANCHOR_SET,
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  filterLeagueMarkets,
  itemDocSlug,
  leagueSlug,
  roundSig,
  utcDay,
  utcMonth,
  validateHourResponse,
  type CollectorGapNote,
  type CollectorMeta,
  type DailyItemPayload,
  type DailyTuple,
  type HistoryMonthPayload,
  type HourTuple,
  type ItemCategory,
  type ItemMeta,
  type TodayCategoryPayload,
} from "./schema.ts";

const ANCHOR_ID_SET = new Set<string>(ANCHOR_LIST);
const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;
const STATE_RETENTION_HOURS = 48;
const WINDOW_HOURS = 24;
const BATCH_LIMIT = 400;

export interface StoreWriteOp {
  refPath: string;
  data: Record<string, unknown>;
}

export async function commitOps(db: Firestore, ops: readonly StoreWriteOp[]): Promise<void> {
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    const slice = ops.slice(i, i + BATCH_LIMIT);
    for (const op of slice) {
      batch.set(db.doc(op.refPath), op.data);
    }
    await batch.commit();
  }
}

// Compact state record: [baseId, quoteCode(0=d,1=c,2=e), baseVol, quoteVol, minRatio|null, maxRatio|null]
// Shrinks SC 1h state from 1.68 MB (>1 MiB Firestore limit!) down to ~130 KB raw.
export type CompactStateTuple = [string, 0 | 1 | 2, number, number, number | null, number | null];

function anchorFromNum(code: 0 | 1 | 2): AnchorId {
  return code === 0 ? ANCHOR_IDS.DIVINE : code === 1 ? ANCHOR_IDS.CHAOS : ANCHOR_IDS.EXALTED;
}

export function encodeStateMarkets(markets: readonly RawMarketRecord[]): CompactStateTuple[] {
  const out: CompactStateTuple[] = [];
  for (const m of markets) {
    const [a, b] = m.market_pair;
    const aIs = ANCHOR_ID_SET.has(a);
    const bIs = ANCHOR_ID_SET.has(b);
    if (!aIs && !bIs) continue;
    // Keep canonical [base, anchor]: for anchor-anchor keep [a, b].
    const baseId = !aIs && bIs ? a : aIs && !bIs ? b : a;
    const quoteId = baseId === a ? b : a;
    if (!ANCHOR_ID_SET.has(quoteId)) continue;
    const quoteCode: 0 | 1 | 2 =
      quoteId === ANCHOR_IDS.DIVINE ? 0 : quoteId === ANCHOR_IDS.CHAOS ? 1 : 2;
    const baseVol = m.volume_traded[baseId] ?? 0;
    const quoteVol = m.volume_traded[quoteId] ?? 0;
    if (baseVol <= 0 || quoteVol <= 0) continue;

    const ratios: number[] = [];
    for (const rMap of [m.lowest_ratio, m.highest_ratio]) {
      if (!rMap) continue;
      const rb = rMap[baseId];
      const rq = rMap[quoteId];
      if (typeof rb === "number" && rb > 0 && typeof rq === "number" && rq > 0) {
        ratios.push(rq / rb);
      }
    }
    const minR = ratios.length > 0 ? Number(Math.min(...ratios).toPrecision(6)) : null;
    const maxR = ratios.length > 0 ? Number(Math.max(...ratios).toPrecision(6)) : null;
    out.push([baseId, quoteCode, baseVol, quoteVol, minR, maxR]);
  }
  return out;
}

export function decodeStateMarkets(
  league: string,
  tuples: readonly CompactStateTuple[],
): RawMarketRecord[] {
  return tuples.map(([baseId, quoteCode, baseVol, quoteVol, minR, maxR]) => {
    const quoteId = anchorFromNum(quoteCode);
    const rec: RawMarketRecord = {
      league,
      market_id: `${baseId}|${quoteId}`,
      market_pair: [baseId, quoteId],
      volume_traded: { [baseId]: baseVol, [quoteId]: quoteVol },
    };
    if (minR !== null && maxR !== null) {
      rec.lowest_ratio = { [baseId]: 1, [quoteId]: minR };
      rec.highest_ratio = { [baseId]: 1, [quoteId]: maxR };
    }
    return rec;
  });
}

export function keepDirectMarketsOnly(markets: readonly RawMarketRecord[]): RawMarketRecord[] {
  return markets.filter(
    (m) => ANCHOR_ID_SET.has(m.market_pair[0]) || ANCHOR_ID_SET.has(m.market_pair[1]),
  );
}

export async function readCollectorMeta(db: Firestore): Promise<CollectorMeta> {
  const snap = await db.doc("meta/collector").get();
  if (!snap.exists) {
    return {
      lastFinishedHour: null,
      lastRunUtc: null,
      lastError: null,
      gaps: [],
      lockOwner: null,
      lockExpiresAtMs: null,
    };
  }
  const d = snap.data() as Partial<CollectorMeta>;
  return {
    lastFinishedHour: typeof d.lastFinishedHour === "number" ? d.lastFinishedHour : null,
    lastRunUtc: typeof d.lastRunUtc === "string" ? d.lastRunUtc : null,
    lastError: typeof d.lastError === "string" ? d.lastError : null,
    gaps: Array.isArray(d.gaps) ? (d.gaps as CollectorGapNote[]) : [],
    lockOwner: typeof d.lockOwner === "string" ? d.lockOwner : null,
    lockExpiresAtMs: typeof d.lockExpiresAtMs === "number" ? d.lockExpiresAtMs : null,
  };
}

export async function acquireLock(
  db: Firestore,
  owner: string,
  ttlMs = DEFAULT_LOCK_TTL_MS,
  nowMs = Date.now(),
): Promise<boolean> {
  const ref = db.doc("meta/collector");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? (snap.data() as Partial<CollectorMeta>) : {};
    if (
      typeof data.lockOwner === "string" &&
      data.lockOwner !== owner &&
      typeof data.lockExpiresAtMs === "number" &&
      data.lockExpiresAtMs > nowMs
    ) {
      return false;
    }
    tx.set(
      ref,
      {
        lastFinishedHour: data.lastFinishedHour ?? null,
        lastRunUtc: data.lastRunUtc ?? null,
        lastError: data.lastError ?? null,
        gaps: Array.isArray(data.gaps) ? data.gaps : [],
        lockOwner: owner,
        lockExpiresAtMs: nowMs + ttlMs,
      },
      { merge: true },
    );
    return true;
  });
}

export async function releaseLock(db: Firestore, owner: string): Promise<void> {
  const ref = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) return;
    const data = snap.data() as Partial<CollectorMeta>;
    if (data.lockOwner === owner) {
      tx.set(ref, { lockOwner: null, lockExpiresAtMs: null }, { merge: true });
    }
  });
}

export async function recordCollectorError(
  db: Firestore,
  error: string,
  gapNote?: CollectorGapNote,
): Promise<void> {
  const ref = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const data = snap.exists ? (snap.data() as Partial<CollectorMeta>) : {};
    const gaps = Array.isArray(data.gaps) ? [...(data.gaps as CollectorGapNote[])] : [];
    if (gapNote && !gaps.some((g) => g.hourId === gapNote.hourId && g.reason === gapNote.reason)) {
      gaps.push(gapNote);
    }
    tx.set(
      ref,
      {
        lastRunUtc: new Date().toISOString(),
        lastError: error,
        gaps,
      },
      { merge: true },
    );
  });
}

async function loadPriorStateHours(
  db: Firestore,
  league: string,
  beforeHourId: number,
  count: number,
): Promise<Array<{ hourId: number; markets: RawMarketRecord[] }>> {
  const slug = leagueSlug(league);
  const refs = [];
  for (let i = count; i >= 1; i--) {
    const h = beforeHourId - i * 3600;
    refs.push(db.doc(`state_hours/${slug}_${h}`));
  }
  const snaps = await db.getAll(...refs);
  const out: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const d = snap.data() as { hourId: number; payload: string };
    const tuples = JSON.parse(d.payload) as CompactStateTuple[];
    out.push({ hourId: d.hourId, markets: decodeStateMarkets(league, tuples) });
  }
  return out;
}

function mergeDailyTuple(
  existing: DailyTuple | undefined,
  day: string,
  tuple: HourTuple,
): DailyTuple {
  // We recompute day average cleanly from the day's history entries when available;
  // this fallback updates incrementally if history isn't loaded.
  const [priceEx, volDiv, units, trustCode] = tuple;
  const isGap = trustCode === 0 || priceEx === null;
  const isSolid = trustCode === 2 ? 1 : 0;
  const gapInc = isGap ? 1 : 0;
  if (!existing) {
    return [day, priceEx, Number(volDiv.toFixed(2)), units, isSolid, gapInc];
  }
  const prevHours = Math.max(0, existing[4] + (existing[1] !== null ? 0 : 0));
  const avg =
    priceEx === null
      ? existing[1]
      : existing[1] === null
        ? priceEx
        : roundSig((existing[1] + priceEx) / 2, 5);
  return [
    day,
    avg,
    Number((existing[2] + volDiv).toFixed(2)),
    existing[3] + units,
    prevHours + isSolid,
    existing[5] + gapInc,
  ];
}

function computeDailyTupleFromHours(
  day: string,
  hoursMap: Record<string, HourTuple>,
): DailyTuple | null {
  let priceSum = 0;
  let priceCount = 0;
  let volSum = 0;
  let unitSum = 0;
  let solidHours = 0;
  let gapHours = 0;
  let anyForDay = false;

  for (const [hKey, t] of Object.entries(hoursMap)) {
    const h = Number(hKey);
    if (!Number.isFinite(h) || utcDay(h) !== day) continue;
    anyForDay = true;
    const [pEx, vDiv, u, trust] = t;
    if (trust === 0 || pEx === null) {
      gapHours++;
    } else {
      priceSum += pEx;
      priceCount++;
      volSum += vDiv;
      unitSum += u;
      if (trust === 2) solidHours++;
    }
  }
  if (!anyForDay) return null;
  return [
    day,
    priceCount > 0 ? roundSig(priceSum / priceCount, 5) : null,
    Number(volSum.toFixed(2)),
    unitSum,
    solidHours,
    gapHours,
  ];
}

export interface ProcessHourOptions {
  leagues: readonly string[];
  itemsMeta: Record<string, ItemMeta>;
  nowMs?: number;
  writeHistoryAndDaily?: boolean;
  sparklineHours?: number;
  pruneState?: boolean;
}

export interface ProcessHourResult {
  ok: boolean;
  hourId: number;
  error?: string;
  writes: number;
  leaguesWritten: string[];
}

export async function processValidatedHour(
  db: Firestore,
  hourId: number,
  rawResponse: unknown,
  opts: ProcessHourOptions,
): Promise<ProcessHourResult> {
  const check = validateHourResponse(hourId, rawResponse, opts.leagues);
  if (!check.ok) {
    await recordCollectorError(db, `Hour ${hourId} rejected: ${check.reason}`, {
      hourId,
      reason: check.reason,
      recordedAtUtc: new Date(opts.nowMs ?? Date.now()).toISOString(),
    });
    return {
      ok: false,
      hourId,
      error: check.reason,
      writes: 0,
      leaguesWritten: [],
    };
  }

  const nowMs = opts.nowMs ?? Date.now();
  const day = utcDay(hourId);
  const month = utcMonth(hourId);
  const writeHistoryAndDaily = opts.writeHistoryAndDaily ?? true;
  const sparklineHours = opts.sparklineHours ?? 48;
  const ops: StoreWriteOp[] = [];
  const leaguesWritten: string[] = [];

  for (const league of opts.leagues) {
    const lSlug = leagueSlug(league);
    const leagueMarkets = keepDirectMarketsOnly(filterLeagueMarkets(check.data.markets, league));
    if (leagueMarkets.length === 0) {
      continue;
    }

    leaguesWritten.push(league);
    const prior = await loadPriorStateHours(db, league, hourId, Math.max(WINDOW_HOURS, sparklineHours) - 1);
    const fullWindow = [...prior, { hourId, markets: leagueMarkets }];
    const series = computeLeagueSeries(fullWindow, league, getTrustThresholds(league));
    const latestSnap: HourLeagueSnapshot = series[series.length - 1]!;
    const sparkSeries = series.slice(-sparklineHours);

    // 1. State hour doc (compact tuples, well under Firestore 1 MiB limit).
    const compactState = encodeStateMarkets(leagueMarkets);
    ops.push({
      refPath: `state_hours/${lSlug}_${hourId}`,
      data: {
        hourId,
        league,
        updatedAtMs: nowMs,
        payload: JSON.stringify(compactState),
      },
    });

    // 2. Latest doc (single read for the start page).
    const latestPayload = buildLatestPayload(sparkSeries);
    ops.push({
      refPath: `latest/${lSlug}`,
      data: {
        hourId,
        league,
        updatedAtMs: nowMs,
        payload: JSON.stringify(latestPayload),
      },
    });

    // 3. Today docs grouped by category (idempotent overwrite keyed by hourId).
    const itemIds = new Set<string>([
      ...Object.keys(latestSnap.items),
      ...Object.keys(latestSnap.gaps),
    ]);
    const byCategory = new Map<ItemCategory, string[]>();
    for (const itemId of itemIds) {
      const cat = classifyCategory(itemId, opts.itemsMeta[itemId]?.itemClass);
      const list = byCategory.get(cat) ?? [];
      list.push(itemId);
      byCategory.set(cat, list);
    }

    const todayRefs = [...byCategory.keys()].map((cat) => db.doc(`today/${lSlug}_${cat}`));
    const todaySnaps = todayRefs.length > 0 ? await db.getAll(...todayRefs) : [];
    const todayByCat = new Map<ItemCategory, TodayCategoryPayload>();
    [...byCategory.keys()].forEach((cat, idx) => {
      const snap = todaySnaps[idx];
      if (snap?.exists) {
        const parsed = JSON.parse((snap.data() as { payload: string }).payload) as TodayCategoryPayload;
        if (parsed.dayUtc === day) {
          todayByCat.set(cat, parsed);
          return;
        }
      }
      todayByCat.set(cat, { dayUtc: day, league, category: cat, items: {} });
    });

    for (const [cat, ids] of byCategory) {
      const payload = todayByCat.get(cat)!;
      for (const id of ids) {
        const tuple = buildHourTupleForItem(latestSnap, id);
        if (!tuple) continue;
        const map = payload.items[id] ?? {};
        map[String(hourId)] = tuple;
        payload.items[id] = map;
      }
      ops.push({
        refPath: `today/${lSlug}_${cat}`,
        data: {
          dayUtc: day,
          league,
          category: cat,
          updatedAtMs: nowMs,
          payload: JSON.stringify(payload),
        },
      });
    }

    // 4. History & Daily docs (idempotent keyed by hourId / dayUtc).
    if (writeHistoryAndDaily) {
      const sortedIds = [...itemIds].sort();
      for (let i = 0; i < sortedIds.length; i += 200) {
        const chunk = sortedIds.slice(i, i + 200);
        const histRefs = chunk.map((id) => db.doc(`history/${lSlug}_${itemDocSlug(id)}_${month}`));
        const dailyRefs = chunk.map((id) => db.doc(`daily/${lSlug}_${itemDocSlug(id)}`));
        const [histSnaps, dailySnaps] = await Promise.all([
          db.getAll(...histRefs),
          db.getAll(...dailyRefs),
        ]);

        for (let j = 0; j < chunk.length; j++) {
          const id = chunk[j]!;
          const tuple = buildHourTupleForItem(latestSnap, id);
          if (!tuple) continue;
          const hDoc = histSnaps[j];
          const histPayload: HistoryMonthPayload = hDoc?.exists
            ? (JSON.parse((hDoc.data() as { payload: string }).payload) as HistoryMonthPayload)
            : { month, league, itemId: id, hours: {} };
          histPayload.hours[String(hourId)] = tuple;

          const iSlug = itemDocSlug(id);
          ops.push({
            refPath: `history/${lSlug}_${iSlug}_${month}`,
            data: {
              month,
              league,
              itemId: id,
              updatedAtMs: nowMs,
              payload: JSON.stringify(histPayload),
            },
          });

          const dDoc = dailySnaps[j];
          const dailyPayload: DailyItemPayload = dDoc?.exists
            ? (JSON.parse((dDoc.data() as { payload: string }).payload) as DailyItemPayload)
            : { league, itemId: id, days: {} };
          const computed = computeDailyTupleFromHours(day, histPayload.hours);
          dailyPayload.days[day] = computed ?? mergeDailyTuple(dailyPayload.days[day], day, tuple);

          // Skip storing empty non-anchor gap days with zero history if price is null and no prior days? Keep explicit gap counts cleanly.
          if (ANCHOR_SET.has(id) || Object.keys(dailyPayload.days).length > 0) {
            ops.push({
              refPath: `daily/${lSlug}_${iSlug}`,
              data: {
                league,
                itemId: id,
                updatedAtMs: nowMs,
                payload: JSON.stringify(dailyPayload),
              },
            });
          }
        }
      }
    }
  }

  // Commit all data docs FIRST, and only THEN advance meta/collector.lastFinishedHour.
  await commitOps(db, ops);

  const metaRef = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(metaRef);
    const prev = snap.exists ? (snap.data() as Partial<CollectorMeta>) : {};
    const prevHour = typeof prev.lastFinishedHour === "number" ? prev.lastFinishedHour : null;
    const nextLast = prevHour === null || hourId > prevHour ? hourId : prevHour;
    tx.set(
      metaRef,
      {
        lastFinishedHour: nextLast,
        lastRunUtc: new Date(nowMs).toISOString(),
        lastError: null,
        gaps: Array.isArray(prev.gaps) ? prev.gaps : [],
      },
      { merge: true },
    );
  });

  // Optional cleanup of old state_hours (>48h old).
  if (opts.pruneState ?? true) {
    const cutoff = hourId - STATE_RETENTION_HOURS * 3600;
    const oldSnaps = await db
      .collection("state_hours")
      .where("hourId", "<", cutoff)
      .limit(100)
      .get();
    if (!oldSnaps.empty) {
      const delBatch = db.batch();
      for (const doc of oldSnaps.docs) delBatch.delete(doc.ref);
      await delBatch.commit();
    }
  }

  return {
    ok: true,
    hourId,
    writes: ops.length + 1,
    leaguesWritten,
  };
}

export interface CollectorFetchFn {
  (hourId: number): Promise<{ status: number; data: unknown | null }>;
}

export interface RunCatchUpOptions {
  leagues: readonly string[];
  itemsMeta: Record<string, ItemMeta>;
  fetchHour: CollectorFetchFn;
  owner?: string;
  startHourIfEmpty: number;
  maxHoursPerRun?: number;
  nowMs?: number;
}

export interface RunCatchUpSummary {
  skippedLocked: boolean;
  processedHours: number[];
  stoppedReason: "caught_up" | "end_of_stream" | "broken_response" | "max_hours" | "locked";
  lastError: string | null;
}

export async function runCatchUp(
  db: Firestore,
  opts: RunCatchUpOptions,
): Promise<RunCatchUpSummary> {
  const owner = opts.owner ?? `collector-${process.pid}-${Date.now()}`;
  const nowMs = opts.nowMs ?? Date.now();
  const gotLock = await acquireLock(db, owner, DEFAULT_LOCK_TTL_MS, nowMs);
  if (!gotLock) {
    return {
      skippedLocked: true,
      processedHours: [],
      stoppedReason: "locked",
      lastError: null,
    };
  }

  const processedHours: number[] = [];
  let stoppedReason: RunCatchUpSummary["stoppedReason"] = "caught_up";
  let lastError: string | null = null;
  const maxHours = opts.maxHoursPerRun ?? 48;

  try {
    const meta = await readCollectorMeta(db);
    let nextHour = meta.lastFinishedHour !== null ? meta.lastFinishedHour + 3600 : opts.startHourIfEmpty;

    for (let i = 0; i < maxHours; i++) {
      const res = await opts.fetchHour(nextHour);
      if (res.status === 404 || res.data === null) {
        stoppedReason = "end_of_stream";
        break;
      }
      if (res.status !== 200) {
        lastError = `Unexpected HTTP ${res.status} for hour ${nextHour}`;
        await recordCollectorError(db, lastError, {
          hourId: nextHour,
          reason: lastError,
          recordedAtUtc: new Date(nowMs).toISOString(),
        });
        stoppedReason = "broken_response";
        break;
      }
      // Handle docs end-of-stream where next_change_id equals requested hourId without marking an error.
      if (
        res.data &&
        typeof res.data === "object" &&
        Number((res.data as Record<string, unknown>)["next_change_id"]) === nextHour
      ) {
        stoppedReason = "end_of_stream";
        break;
      }

      const proc = await processValidatedHour(db, nextHour, res.data, {
        leagues: opts.leagues,
        itemsMeta: opts.itemsMeta,
        nowMs,
        writeHistoryAndDaily: true,
        pruneState: true,
      });
      if (!proc.ok) {
        lastError = proc.error ?? `Hour ${nextHour} failed validation`;
        stoppedReason = "broken_response";
        break;
      }
      processedHours.push(nextHour);
      nextHour += 3600;
      if (i === maxHours - 1) {
        stoppedReason = "max_hours";
      }
    }
  } finally {
    await releaseLock(db, owner);
  }

  return { skippedLocked: false, processedHours, stoppedReason, lastError };
}
