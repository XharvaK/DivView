import type { Firestore } from "firebase-admin/firestore";
import { priceListId, priceListText } from "../shared/price-list.ts";
import { computeLeagueSeries, getTrustThresholds } from "../shared/pricing.ts";
import {
  ANCHOR_IDS,
  ANCHOR_LIST,
  PAIR_DIV_CHAOS_ID,
  type AnchorId,
  type HourLeagueSnapshot,
  type RawMarketRecord,
} from "../shared/types.ts";
import {
  ALL_CATEGORIES,
  ANCHOR_SET,
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  decodeDocPayload,
  encodeGz,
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
  type LatestDocPayload,
  type TodayCategoryPayload,
} from "./schema.ts";

const ANCHOR_ID_SET = new Set<string>(ANCHOR_LIST);
const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;
const STATE_RETENTION_HOURS = 48;
const WINDOW_HOURS = 48;
const BATCH_LIMIT = 400;
const GAP_SKIP_AFTER_SECONDS = 6 * 3600;
const GAP_RETRY_INTERVAL_MS = 24 * 3600 * 1000;
const GAP_RETRY_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_FORWARD_PROBE_HOURS = 48;

export interface IoCounter {
  reads: number;
  writes: number;
  deletes: number;
}

export function createIoCounter(): IoCounter {
  return { reads: 0, writes: 0, deletes: 0 };
}

export interface StoreWriteOp {
  refPath: string;
  data: Record<string, unknown>;
}

export async function commitOps(
  db: Firestore,
  ops: readonly StoreWriteOp[],
  io?: IoCounter,
): Promise<void> {
  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    const slice = ops.slice(i, i + BATCH_LIMIT);
    for (const op of slice) {
      batch.set(db.doc(op.refPath), op.data);
    }
    await batch.commit();
    if (io) io.writes += slice.length;
  }
}

// Compact state record: [baseId, quoteCode(0=d,1=c,2=e), baseVol, quoteVol, minRatio|null, maxRatio|null]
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

export async function readCollectorMeta(db: Firestore, io?: IoCounter): Promise<CollectorMeta> {
  const snap = await db.doc("meta/collector").get();
  if (io) io.reads += 1;
  if (!snap.exists) {
    return {
      lastFinishedHour: null,
      lastFlushedDay: null,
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
    lastFlushedDay: typeof d.lastFlushedDay === "string" ? d.lastFlushedDay : null,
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
  io?: IoCounter,
): Promise<boolean> {
  const ref = db.doc("meta/collector");
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (io) io.reads += 1;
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
        lastFlushedDay: data.lastFlushedDay ?? null,
        lastRunUtc: data.lastRunUtc ?? null,
        lastError: data.lastError ?? null,
        gaps: Array.isArray(data.gaps) ? data.gaps : [],
        lockOwner: owner,
        lockExpiresAtMs: nowMs + ttlMs,
      },
      { merge: true },
    );
    if (io) io.writes += 1;
    return true;
  });
}

export async function releaseLock(
  db: Firestore,
  owner: string,
  io?: IoCounter,
): Promise<void> {
  const ref = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (io) io.reads += 1;
    if (!snap.exists) return;
    const data = snap.data() as Partial<CollectorMeta>;
    if (data.lockOwner === owner) {
      tx.set(ref, { lockOwner: null, lockExpiresAtMs: null }, { merge: true });
      if (io) io.writes += 1;
    }
  });
}

export async function recordCollectorError(
  db: Firestore,
  error: string,
  gapNote?: CollectorGapNote,
  advanceLastFinishedTo?: number,
  io?: IoCounter,
): Promise<void> {
  const ref = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (io) io.reads += 1;
    const data = snap.exists ? (snap.data() as Partial<CollectorMeta>) : {};
    const gaps = Array.isArray(data.gaps) ? [...(data.gaps as CollectorGapNote[])] : [];
    if (gapNote) {
      const idx = gaps.findIndex((g) => g.hourId === gapNote.hourId);
      if (idx === -1) gaps.push(gapNote);
      else {
        const existing = gaps[idx]!;
        gaps[idx] = {
          ...existing,
          reason: gapNote.reason,
          lastRetryUtc: gapNote.lastRetryUtc,
          attempts: existing.attempts + 1,
        };
      }
    }
    const prevLast = typeof data.lastFinishedHour === "number" ? data.lastFinishedHour : null;
    const nextLast =
      advanceLastFinishedTo !== undefined &&
      (prevLast === null || advanceLastFinishedTo > prevLast)
        ? advanceLastFinishedTo
        : prevLast;

    tx.set(
      ref,
      {
        lastFinishedHour: nextLast,
        lastRunUtc: new Date().toISOString(),
        lastError: error,
        gaps,
      },
      { merge: true },
    );
    if (io) io.writes += 1;
  });
}

async function loadPriorStateHours(
  db: Firestore,
  league: string,
  beforeHourId: number,
  count: number,
  io?: IoCounter,
): Promise<Array<{ hourId: number; markets: RawMarketRecord[] }>> {
  const slug = leagueSlug(league);
  const refs = [];
  for (let i = count; i >= 1; i--) {
    refs.push(db.doc(`state_hours/${slug}_${beforeHourId - i * 3600}`));
  }
  if (refs.length === 0) return [];
  const snaps = await db.getAll(...refs);
  if (io) io.reads += snaps.length;
  const out: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
  for (const snap of snaps) {
    if (!snap.exists) continue;
    const d = snap.data() as Record<string, unknown>;
    const tuples = decodeDocPayload<CompactStateTuple[]>(d);
    if (!tuples) continue;
    out.push({ hourId: d["hourId"] as number, markets: decodeStateMarkets(league, tuples) });
  }
  return out;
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

/**
 * Reads the completed day's today/{league}_{category} documents, merges them idempotently
 * into history/{league}_{item}_{YYYY-MM} and daily/{league}_{item}, and only after all
 * batches commit sets meta/collector.lastFlushedDay = dayUtc.
 * Safe to re-run after a halfway crash.
 */
export async function flushCompletedDay(
  db: Firestore,
  dayUtc: string,
  leagues: readonly string[],
  nowMs = Date.now(),
  io?: IoCounter,
): Promise<{ itemsFlushed: number; opsWritten: number }> {
  const month = dayUtc.slice(0, 7);
  const ops: StoreWriteOp[] = [];
  let itemsFlushed = 0;

  for (const league of leagues) {
    const lSlug = leagueSlug(league);
    const todayRefs = ALL_CATEGORIES.map((cat) => db.doc(`today/${lSlug}_${cat}`));
    const todaySnaps = await db.getAll(...todayRefs);
    if (io) io.reads += todaySnaps.length;

    const hoursByItem = new Map<string, Record<string, HourTuple>>();
    for (const snap of todaySnaps) {
      if (!snap.exists) continue;
      const payload = decodeDocPayload<TodayCategoryPayload>(
        snap.data() as Record<string, unknown>,
      );
      if (!payload || payload.dayUtc !== dayUtc) continue;
      for (const [itemId, hourMap] of Object.entries(payload.items)) {
        const dst = hoursByItem.get(itemId) ?? {};
        for (const [hKey, tuple] of Object.entries(hourMap)) {
          dst[hKey] = tuple;
        }
        hoursByItem.set(itemId, dst);
      }
    }

    const itemIds = [...hoursByItem.keys()].sort();
    itemsFlushed += itemIds.length;
    for (let i = 0; i < itemIds.length; i += 200) {
      const chunk = itemIds.slice(i, i + 200);
      const histRefs = chunk.map((id) => db.doc(`history/${lSlug}_${itemDocSlug(id)}_${month}`));
      const dailyRefs = chunk.map((id) => db.doc(`daily/${lSlug}_${itemDocSlug(id)}`));
      const [histSnaps, dailySnaps] = await Promise.all([
        db.getAll(...histRefs),
        db.getAll(...dailyRefs),
      ]);
      if (io) io.reads += histSnaps.length + dailySnaps.length;

      for (let j = 0; j < chunk.length; j++) {
        const id = chunk[j]!;
        const dayHours = hoursByItem.get(id)!;
        const iSlug = itemDocSlug(id);

        const hSnap = histSnaps[j];
        const histPayload: HistoryMonthPayload =
          (hSnap?.exists
            ? decodeDocPayload<HistoryMonthPayload>(hSnap.data() as Record<string, unknown>)
            : null) ?? { month, league, itemId: id, hours: {} };
        for (const [hKey, tuple] of Object.entries(dayHours)) {
          histPayload.hours[hKey] = tuple;
        }
        ops.push({
          refPath: `history/${lSlug}_${iSlug}_${month}`,
          data: {
            month,
            league,
            itemId: id,
            updatedAtMs: nowMs,
            payloadGz: encodeGz(histPayload),
          },
        });

        const dSnap = dailySnaps[j];
        const dailyPayload: DailyItemPayload =
          (dSnap?.exists
            ? decodeDocPayload<DailyItemPayload>(dSnap.data() as Record<string, unknown>)
            : null) ?? { league, itemId: id, days: {} };
        const dayTuple = computeDailyTupleFromHours(dayUtc, histPayload.hours);
        if (dayTuple && (ANCHOR_SET.has(id) || Object.keys(dailyPayload.days).length >= 0)) {
          dailyPayload.days[dayUtc] = dayTuple;
        }
        ops.push({
          refPath: `daily/${lSlug}_${iSlug}`,
          data: {
            league,
            itemId: id,
            updatedAtMs: nowMs,
            payloadGz: encodeGz(dailyPayload),
          },
        });
      }
    }
  }

  await commitOps(db, ops, io);

  // Advance lastFlushedDay ONLY after all history/daily batches succeed.
  const metaRef = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(metaRef);
    if (io) io.reads += 1;
    const prev = snap.exists ? (snap.data() as Partial<CollectorMeta>) : {};
    const prevDay = typeof prev.lastFlushedDay === "string" ? prev.lastFlushedDay : null;
    const nextDay = prevDay === null || dayUtc > prevDay ? dayUtc : prevDay;
    tx.set(metaRef, { lastFlushedDay: nextDay }, { merge: true });
    if (io) io.writes += 1;
  });

  return { itemsFlushed, opsWritten: ops.length + 1 };
}

export interface ProcessHourOptions {
  leagues: readonly string[];
  itemsMeta: Record<string, ItemMeta>;
  nowMs?: number;
  pruneState?: boolean;
  io?: IoCounter;
  // Optional in-run cache of recent state_hours to keep catch-up reads minimal.
  stateCache?: Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>;
  latestCache?: Map<string, LatestDocPayload>;
  todayCache?: Map<string, TodayCategoryPayload>;
}

export interface ProcessHourResult {
  ok: boolean;
  hourId: number;
  error?: string;
  writes: number;
  leaguesWritten: string[];
  flushedDay?: string;
}

export async function processValidatedHour(
  db: Firestore,
  hourId: number,
  rawResponse: unknown,
  opts: ProcessHourOptions,
): Promise<ProcessHourResult> {
  const io = opts.io;
  const check = validateHourResponse(hourId, rawResponse, opts.leagues);
  if (!check.ok) {
    const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString();
    await recordCollectorError(
      db,
      `Hour ${hourId} rejected: ${check.reason}`,
      {
        hourId,
        reason: check.reason,
        firstSeenUtc: nowIso,
        lastRetryUtc: nowIso,
        attempts: 1,
      },
      undefined,
      io,
    );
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
  const ops: StoreWriteOp[] = [];
  const leaguesWritten: string[] = [];
  let flushedDay: string | undefined;

  // Read existing today docs across leagues FIRST to detect UTC day rollover before overwriting.
  const meta = await readCollectorMeta(db, io);
  const leagueTodayData = new Map<string, Map<ItemCategory, TodayCategoryPayload>>();
  let pendingPrevDay: string | null = null;

  for (const league of opts.leagues) {
    const lSlug = leagueSlug(league);
    const catMap = new Map<ItemCategory, TodayCategoryPayload>();
    const needFetch: ItemCategory[] = [];
    for (const cat of ALL_CATEGORIES) {
      const cached = opts.todayCache?.get(`${lSlug}_${cat}`);
      if (cached) catMap.set(cat, cached);
      else needFetch.push(cat);
    }
    if (needFetch.length > 0) {
      const snaps = await db.getAll(...needFetch.map((cat) => db.doc(`today/${lSlug}_${cat}`)));
      if (io) io.reads += snaps.length;
      needFetch.forEach((cat, idx) => {
        const snap = snaps[idx];
        if (!snap?.exists) return;
        const parsed = decodeDocPayload<TodayCategoryPayload>(snap.data() as Record<string, unknown>);
        if (parsed) {
          catMap.set(cat, parsed);
          opts.todayCache?.set(`${lSlug}_${cat}`, parsed);
        }
      });
    }
    for (const p of catMap.values()) {
      if (p.dayUtc < day && (pendingPrevDay === null || p.dayUtc > pendingPrevDay)) {
        pendingPrevDay = p.dayUtc;
      }
    }
    leagueTodayData.set(league, catMap);
  }

  // Flush completed previous UTC day into history + daily BEFORE overwriting today.
  if (pendingPrevDay && (meta.lastFlushedDay === null || pendingPrevDay > meta.lastFlushedDay)) {
    await flushCompletedDay(db, pendingPrevDay, opts.leagues, nowMs, io);
    flushedDay = pendingPrevDay;
  }

  for (const league of opts.leagues) {
    const lSlug = leagueSlug(league);
    const leagueMarkets = keepDirectMarketsOnly(filterLeagueMarkets(check.data.markets, league));
    if (leagueMarkets.length === 0) continue;

    leaguesWritten.push(league);

    // Load trailing 47 prior hours (use in-run cache when catching up multiple hours).
    let prior = opts.stateCache?.get(league);
    if (!prior) {
      prior = await loadPriorStateHours(db, league, hourId, WINDOW_HOURS - 1, io);
    } else {
      prior = prior.filter((p) => p.hourId < hourId && p.hourId >= hourId - (WINDOW_HOURS - 1) * 3600);
    }
    const fullWindow = [...prior, { hourId, markets: leagueMarkets }];
    const series = computeLeagueSeries(fullWindow, league, getTrustThresholds(league));
    const latestSnap: HourLeagueSnapshot = series[series.length - 1]!;
    opts.stateCache?.set(
      league,
      fullWindow.slice(-(WINDOW_HOURS - 1)),
    );

    // Load previous latest doc to retain 48h anchor sparklines with 1 read.
    let prevLatest: LatestDocPayload | null = opts.latestCache?.get(league) ?? null;
    if (!prevLatest) {
      const prevSnap = await db.doc(`latest/${lSlug}`).get();
      if (io) io.reads += 1;
      if (prevSnap.exists) {
        prevLatest = decodeDocPayload<LatestDocPayload>(prevSnap.data() as Record<string, unknown>);
      }
    }

    // 1. State hour doc (compact tuples, gzip Bytes).
    const compactState = encodeStateMarkets(leagueMarkets);
    ops.push({
      refPath: `state_hours/${lSlug}_${hourId}`,
      data: {
        hourId,
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(compactState),
      },
    });

    // 2. Latest doc (single read for the start page, gzip Bytes, no row sparklines).
    const latestPayload = buildLatestPayload(series, opts.itemsMeta, prevLatest);
    opts.latestCache?.set(league, latestPayload);
    ops.push({
      refPath: `latest/${lSlug}`,
      data: {
        hourId,
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(latestPayload),
      },
    });
    // The same prices as plain text for AI assistants. The website itself never loads this one.
    ops.push({
      refPath: `latest/${priceListId(lSlug)}`,
      data: { hourId, league, updatedAtMs: nowMs, text: priceListText(latestPayload) },
    });

    // 3. Today docs grouped by category (gzip Bytes, idempotent overwrite keyed by hourId).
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

    const catMap = leagueTodayData.get(league)!;
    // Also record the direct Divine -> Chaos market rate once per hour inside currency.
    const divC = latestSnap.anchors.divineInChaos;
    if (divC && divC.priceInAnchor > 0) {
      const existingCurr = catMap.get("currency");
      const currPayload: TodayCategoryPayload =
        existingCurr && existingCurr.dayUtc === day
          ? existingCurr
          : { dayUtc: day, league, category: "currency", items: {} };
      const pairMap = currPayload.items[PAIR_DIV_CHAOS_ID] ?? {};
      pairMap[String(hourId)] = [
        roundSig(divC.priceInAnchor, 5),
        Number(divC.itemVolume.toFixed(2)),
        divC.itemVolume,
        2,
        1,
        0,
      ];
      currPayload.items[PAIR_DIV_CHAOS_ID] = pairMap;
      catMap.set("currency", currPayload);
      if (!byCategory.has("currency")) byCategory.set("currency", []);
    }

    for (const [cat, ids] of byCategory) {
      const existing = catMap.get(cat);
      const payload: TodayCategoryPayload =
        existing && existing.dayUtc === day
          ? existing
          : { dayUtc: day, league, category: cat, items: {} };
      for (const id of ids) {
        const tuple = buildHourTupleForItem(latestSnap, id);
        if (!tuple) continue;
        const map = payload.items[id] ?? {};
        map[String(hourId)] = tuple;
        payload.items[id] = map;
      }
      catMap.set(cat, payload);
      opts.todayCache?.set(`${lSlug}_${cat}`, payload);
      ops.push({
        refPath: `today/${lSlug}_${cat}`,
        data: {
          dayUtc: day,
          league,
          category: cat,
          updatedAtMs: nowMs,
          payloadGz: encodeGz(payload),
        },
      });
    }
  }

  // Commit state_hours + latest + today FIRST, then advance meta/collector.lastFinishedHour.
  await commitOps(db, ops, io);

  const metaRef = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(metaRef);
    if (io) io.reads += 1;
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
    if (io) io.writes += 1;
  });

  // Optional cleanup of old state_hours (>48h old).
  if (opts.pruneState ?? true) {
    const cutoff = hourId - STATE_RETENTION_HOURS * 3600;
    const oldSnaps = await db
      .collection("state_hours")
      .where("hourId", "<", cutoff)
      .limit(100)
      .get();
    if (io) io.reads += Math.max(1, oldSnaps.size);
    if (!oldSnaps.empty) {
      const delBatch = db.batch();
      for (const doc of oldSnaps.docs) delBatch.delete(doc.ref);
      await delBatch.commit();
      if (io) io.deletes += oldSnaps.size;
    }
  }

  return {
    ok: true,
    hourId,
    writes: ops.length + 1,
    leaguesWritten,
    flushedDay,
  };
}

async function backfillSingleGapHour(
  db: Firestore,
  hourId: number,
  rawResponse: unknown,
  leagues: readonly string[],
  nowMs: number,
  io?: IoCounter,
): Promise<boolean> {
  const check = validateHourResponse(hourId, rawResponse, leagues);
  if (!check.ok) return false;

  const day = utcDay(hourId);
  const month = utcMonth(hourId);
  const ops: StoreWriteOp[] = [];

  for (const league of leagues) {
    const lSlug = leagueSlug(league);
    const leagueMarkets = keepDirectMarketsOnly(filterLeagueMarkets(check.data.markets, league));
    if (leagueMarkets.length === 0) continue;

    const prior = await loadPriorStateHours(db, league, hourId, WINDOW_HOURS - 1, io);
    const series = computeLeagueSeries([...prior, { hourId, markets: leagueMarkets }], league, getTrustThresholds(league));
    const snap = series[series.length - 1]!;

    ops.push({
      refPath: `state_hours/${lSlug}_${hourId}`,
      data: {
        hourId,
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(encodeStateMarkets(leagueMarkets)),
      },
    });

    const ids = [...new Set([...Object.keys(snap.items), ...Object.keys(snap.gaps)])].sort();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const histRefs = chunk.map((id) => db.doc(`history/${lSlug}_${itemDocSlug(id)}_${month}`));
      const dailyRefs = chunk.map((id) => db.doc(`daily/${lSlug}_${itemDocSlug(id)}`));
      const [histSnaps, dailySnaps] = await Promise.all([
        db.getAll(...histRefs),
        db.getAll(...dailyRefs),
      ]);
      if (io) io.reads += histSnaps.length + dailySnaps.length;

      for (let j = 0; j < chunk.length; j++) {
        const id = chunk[j]!;
        const tuple = buildHourTupleForItem(snap, id);
        if (!tuple) continue;
        const iSlug = itemDocSlug(id);

        const hSnap = histSnaps[j];
        const histPayload: HistoryMonthPayload =
          (hSnap?.exists
            ? decodeDocPayload<HistoryMonthPayload>(hSnap.data() as Record<string, unknown>)
            : null) ?? { month, league, itemId: id, hours: {} };
        histPayload.hours[String(hourId)] = tuple;
        ops.push({
          refPath: `history/${lSlug}_${iSlug}_${month}`,
          data: { month, league, itemId: id, updatedAtMs: nowMs, payloadGz: encodeGz(histPayload) },
        });

        const dSnap = dailySnaps[j];
        const dailyPayload: DailyItemPayload =
          (dSnap?.exists
            ? decodeDocPayload<DailyItemPayload>(dSnap.data() as Record<string, unknown>)
            : null) ?? { league, itemId: id, days: {} };
        const dayTuple = computeDailyTupleFromHours(day, histPayload.hours);
        if (dayTuple) {
          dailyPayload.days[day] = dayTuple;
        }
        ops.push({
          refPath: `daily/${lSlug}_${iSlug}`,
          data: { league, itemId: id, updatedAtMs: nowMs, payloadGz: encodeGz(dailyPayload) },
        });
      }
    }
  }

  await commitOps(db, ops, io);
  return true;
}

export interface CollectorFetchFn {
  (hourId: number): Promise<{ status: number; data: unknown | null }>;
}

export async function retryDueGaps(
  db: Firestore,
  opts: {
    leagues: readonly string[];
    fetchHour: CollectorFetchFn;
    nowMs?: number;
    io?: IoCounter;
  },
): Promise<{ retried: number[]; resolved: number[] }> {
  const nowMs = opts.nowMs ?? Date.now();
  const meta = await readCollectorMeta(db, opts.io);
  const retried: number[] = [];
  const resolved: number[] = [];
  let changed = false;

  const updatedGaps = meta.gaps.map((g) => ({ ...g }));
  for (const gap of updatedGaps) {
    if (gap.resolved) continue;
    const firstSeenMs = Date.parse(gap.firstSeenUtc);
    const lastRetryMs = Date.parse(gap.lastRetryUtc);
    if (!Number.isFinite(firstSeenMs) || nowMs - firstSeenMs > GAP_RETRY_MAX_AGE_MS) continue;
    if (Number.isFinite(lastRetryMs) && nowMs - lastRetryMs < GAP_RETRY_INTERVAL_MS) continue;

    retried.push(gap.hourId);
    changed = true;
    gap.lastRetryUtc = new Date(nowMs).toISOString();
    gap.attempts += 1;

    const res = await opts.fetchHour(gap.hourId);
    if (
      res.status === 200 &&
      res.data !== null &&
      typeof res.data === "object" &&
      Number((res.data as Record<string, unknown>)["next_change_id"]) !== gap.hourId
    ) {
      const ok = await backfillSingleGapHour(db, gap.hourId, res.data, opts.leagues, nowMs, opts.io);
      if (ok) {
        gap.resolved = true;
        resolved.push(gap.hourId);
      }
    }
  }

  if (changed) {
    await db.doc("meta/collector").set({ gaps: updatedGaps }, { merge: true });
    if (opts.io) opts.io.writes += 1;
  }

  return { retried, resolved };
}

export interface RunCatchUpOptions {
  leagues: readonly string[];
  itemsMeta: Record<string, ItemMeta>;
  fetchHour: CollectorFetchFn;
  owner?: string;
  startHourIfEmpty: number;
  maxHoursPerRun?: number;
  nowMs?: number;
  io?: IoCounter;
  skipGapRetries?: boolean;
}

export interface RunCatchUpSummary {
  skippedLocked: boolean;
  processedHours: number[];
  skippedGaps: number[];
  resolvedGaps: number[];
  flushedDays: string[];
  stoppedReason: "caught_up" | "end_of_stream" | "broken_response" | "max_hours" | "locked";
  lastError: string | null;
}

async function hasLaterFinishedHour(
  fromHour: number,
  maxHour: number,
  leagues: readonly string[],
  fetchHour: CollectorFetchFn,
): Promise<boolean> {
  for (let i = 1; i <= MAX_FORWARD_PROBE_HOURS; i++) {
    const h = fromHour + i * 3600;
    if (h > maxHour) break;
    const res = await fetchHour(h);
    if (res.status === 200 && res.data !== null) {
      const check = validateHourResponse(h, res.data, leagues);
      if (check.ok) return true;
    }
  }
  return false;
}

export async function runCatchUp(
  db: Firestore,
  opts: RunCatchUpOptions,
): Promise<RunCatchUpSummary> {
  const io = opts.io;
  const owner = opts.owner ?? `collector-${process.pid}-${Date.now()}`;
  const nowMs = opts.nowMs ?? Date.now();
  const gotLock = await acquireLock(db, owner, DEFAULT_LOCK_TTL_MS, nowMs, io);
  if (!gotLock) {
    return {
      skippedLocked: true,
      processedHours: [],
      skippedGaps: [],
      resolvedGaps: [],
      flushedDays: [],
      stoppedReason: "locked",
      lastError: null,
    };
  }

  const processedHours: number[] = [];
  const skippedGaps: number[] = [];
  let resolvedGaps: number[] = [];
  const flushedDays: string[] = [];
  let stoppedReason: RunCatchUpSummary["stoppedReason"] = "caught_up";
  let lastError: string | null = null;
  const maxHours = opts.maxHoursPerRun ?? 48;
  const maxPossibleHour = Math.floor(nowMs / 1000 / 3600) * 3600;

  const stateCache = new Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>();
  const latestCache = new Map<string, LatestDocPayload>();
  const todayCache = new Map<string, TodayCategoryPayload>();

  try {
    if (!opts.skipGapRetries) {
      const retried = await retryDueGaps(db, {
        leagues: opts.leagues,
        fetchHour: opts.fetchHour,
        nowMs,
        io,
      });
      resolvedGaps = retried.resolved;
    }

    const meta = await readCollectorMeta(db, io);
    let nextHour =
      meta.lastFinishedHour !== null ? meta.lastFinishedHour + 3600 : opts.startHourIfEmpty;

    for (let i = 0; i < maxHours; i++) {
      const res = await opts.fetchHour(nextHour);
      const isEndMarker =
        res.status === 404 ||
        res.data === null ||
        (res.status === 200 &&
          typeof res.data === "object" &&
          res.data !== null &&
          Number((res.data as Record<string, unknown>)["next_change_id"]) === nextHour);

      const ageSec = Math.floor(nowMs / 1000) - (nextHour + 3600);
      if (isEndMarker) {
        if (ageSec > GAP_SKIP_AFTER_SECONDS) {
          const laterExists = await hasLaterFinishedHour(
            nextHour,
            maxPossibleHour,
            opts.leagues,
            opts.fetchHour,
          );
          if (laterExists) {
            const nowIso = new Date(nowMs).toISOString();
            await recordCollectorError(
              db,
              `Hour ${nextHour} missing (>6h late), skipped as gap`,
              {
                hourId: nextHour,
                reason: res.status === 404 ? "missing_404" : "end_of_stream_gap",
                firstSeenUtc: nowIso,
                lastRetryUtc: nowIso,
                attempts: 1,
              },
              nextHour,
              io,
            );
            skippedGaps.push(nextHour);
            nextHour += 3600;
            continue;
          }
        }
        stoppedReason = "end_of_stream";
        break;
      }

      if (res.status !== 200) {
        const msg = `Unexpected HTTP ${res.status} for hour ${nextHour}`;
        const laterExists =
          ageSec > GAP_SKIP_AFTER_SECONDS
            ? await hasLaterFinishedHour(nextHour, maxPossibleHour, opts.leagues, opts.fetchHour)
            : false;
        const nowIso = new Date(nowMs).toISOString();
        await recordCollectorError(
          db,
          msg,
          {
            hourId: nextHour,
            reason: `http_${res.status}`,
            firstSeenUtc: nowIso,
            lastRetryUtc: nowIso,
            attempts: 1,
          },
          laterExists ? nextHour : undefined,
          io,
        );
        if (laterExists) {
          skippedGaps.push(nextHour);
          nextHour += 3600;
          continue;
        }
        lastError = msg;
        stoppedReason = "broken_response";
        break;
      }

      const check = validateHourResponse(nextHour, res.data, opts.leagues);
      if (!check.ok) {
        const laterExists =
          ageSec > GAP_SKIP_AFTER_SECONDS
            ? await hasLaterFinishedHour(nextHour, maxPossibleHour, opts.leagues, opts.fetchHour)
            : false;
        const nowIso = new Date(nowMs).toISOString();
        await recordCollectorError(
          db,
          `Hour ${nextHour} rejected: ${check.reason}`,
          {
            hourId: nextHour,
            reason: check.reason,
            firstSeenUtc: nowIso,
            lastRetryUtc: nowIso,
            attempts: 1,
          },
          laterExists ? nextHour : undefined,
          io,
        );
        if (laterExists) {
          skippedGaps.push(nextHour);
          nextHour += 3600;
          continue;
        }
        lastError = check.reason;
        stoppedReason = "broken_response";
        break;
      }

      const proc = await processValidatedHour(db, nextHour, res.data, {
        leagues: opts.leagues,
        itemsMeta: opts.itemsMeta,
        nowMs,
        pruneState: true,
        io,
        stateCache,
        latestCache,
        todayCache,
      });
      if (!proc.ok) {
        lastError = proc.error ?? `Hour ${nextHour} failed validation`;
        stoppedReason = "broken_response";
        break;
      }
      if (proc.flushedDay) flushedDays.push(proc.flushedDay);
      processedHours.push(nextHour);
      nextHour += 3600;
      if (i === maxHours - 1) {
        stoppedReason = "max_hours";
      }
    }
  } finally {
    await releaseLock(db, owner, io);
  }

  return {
    skippedLocked: false,
    processedHours,
    skippedGaps,
    resolvedGaps,
    flushedDays,
    stoppedReason,
    lastError,
  };
}
