import type { DocumentSnapshot, Firestore } from "firebase-admin/firestore";
import { priceListId, priceListText } from "../shared/price-list.ts";
import { computeLeagueSeriesWithSeed, getTrustThresholds } from "../shared/pricing.ts";
import {
  ANCHOR_IDS,
  ANCHOR_LIST,
  PAIR_DIV_CHAOS_ID,
  type AnchorId,
  type HourLeagueSnapshot,
  type RawMarketRecord,
  type SeriesSeed,
} from "../shared/types.ts";
import {
  ALL_CATEGORIES,
  ANCHOR_SET,
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  decodeDocPayload,
  decodeGz,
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
import {
  pruneStateDayCache,
  readStateDayCache,
  writeStateDayCache,
} from "./state-day-cache.ts";

const ANCHOR_ID_SET = new Set<string>(ANCHOR_LIST);
const DEFAULT_LOCK_TTL_MS = 10 * 60 * 1000;
const STATE_RETENTION_HOURS = 192; // 8 UTC days so trailing 168h is always complete
const WINDOW_HOURS = 168;
const BATCH_LIMIT = 400;
const GAP_SKIP_AFTER_SECONDS = 6 * 3600;
const GAP_RETRY_INTERVAL_MS = 24 * 3600 * 1000;
const GAP_RETRY_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
const MAX_FORWARD_PROBE_HOURS = 48;

export interface IoCounter {
  reads: number;
  writes: number;
  deletes: number;
  bytesRead: number;
  stateDayCacheHits: number;
  stateDayCacheMisses: number;
}

export function createIoCounter(): IoCounter {
  return {
    reads: 0,
    writes: 0,
    deletes: 0,
    bytesRead: 0,
    stateDayCacheHits: 0,
    stateDayCacheMisses: 0,
  };
}

function valueBytes(val: unknown): number {
  if (val === null || val === undefined || typeof val === "boolean") return 1;
  if (typeof val === "number") return 8;
  if (typeof val === "string") return Buffer.byteLength(val, "utf8") + 1;
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) return val.byteLength;
  if (Array.isArray(val)) {
    let total = 0;
    for (const item of val) total += valueBytes(item);
    return total;
  }
  if (typeof val === "object") {
    let total = 0;
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      total += Buffer.byteLength(k, "utf8") + 1 + valueBytes(v);
    }
    return total;
  }
  return 0;
}

function snapshotBytes(snap: DocumentSnapshot): number {
  if (!snap.exists) return 0;
  const data = snap.data();
  if (!data) return 0;
  return Buffer.byteLength(snap.ref.path, "utf8") + valueBytes(data);
}

function recordRead(io: IoCounter | undefined, snap: DocumentSnapshot): void {
  if (!io) return;
  io.reads += 1;
  io.bytesRead += snapshotBytes(snap);
}

function recordReads(
  io: IoCounter | undefined,
  snaps: readonly DocumentSnapshot[],
  minReads = 0,
): void {
  if (!io) return;
  io.reads += Math.max(minReads, snaps.length);
  for (const snap of snaps) {
    io.bytesRead += snapshotBytes(snap);
  }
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

// Interned daily state payload: one doc per (league, UTC day) cuts collector reads drastically.
export type DailyStateEntry = [number, 0 | 1 | 2, number, number, number | null, number | null];
export interface DailyStatePayload {
  dayUtc: string;
  ids: string[];
  hours: Array<[number, DailyStateEntry[]]>;
}

export interface StateMetaEntry {
  hourId: number;
  seed: SeriesSeed;
}
export interface StateMetaPayload {
  curr: StateMetaEntry | null;
  prev: StateMetaEntry | null;
}

export function dayEndHourId(dayUtc: string): number {
  return Math.floor(Date.parse(`${dayUtc}T23:00:00Z`) / 1000);
}

export function upsertDailyStateHour(
  existing: DailyStatePayload | null,
  dayUtc: string,
  hourId: number,
  tuples: readonly CompactStateTuple[],
): DailyStatePayload {
  const ids = existing ? [...existing.ids] : [];
  const idxById = new Map<string, number>();
  ids.forEach((id, i) => idxById.set(id, i));

  const entries: DailyStateEntry[] = tuples.map(([baseId, qCode, bv, qv, minR, maxR]) => {
    let idx = idxById.get(baseId);
    if (idx === undefined) {
      idx = ids.length;
      ids.push(baseId);
      idxById.set(baseId, idx);
    }
    return [idx, qCode, bv, qv, minR, maxR];
  });

  const hours = existing ? existing.hours.filter(([h]) => h !== hourId) : [];
  hours.push([hourId, entries]);
  hours.sort((a, b) => a[0] - b[0]);
  return { dayUtc, ids, hours };
}

export function decodeDailyStateHours(
  league: string,
  payload: DailyStatePayload,
): Array<{ hourId: number; markets: RawMarketRecord[] }> {
  return payload.hours.map(([hourId, entries]) => {
    const tuples: CompactStateTuple[] = [];
    for (const [idx, qCode, bv, qv, minR, maxR] of entries) {
      const baseId = payload.ids[idx];
      if (!baseId) continue;
      tuples.push([baseId, qCode, bv, qv, minR, maxR]);
    }
    return { hourId, markets: decodeStateMarkets(league, tuples) };
  });
}

export function buildDailyStatePayload(
  dayUtc: string,
  dayHours: ReadonlyArray<{ hourId: number; markets: readonly RawMarketRecord[] }>,
): DailyStatePayload {
  let doc: DailyStatePayload | null = null;
  for (const h of dayHours) {
    doc = upsertDailyStateHour(doc, dayUtc, h.hourId, encodeStateMarkets(h.markets));
  }
  return doc ?? { dayUtc, ids: [], hours: [] };
}

function recentDayKeys(hourId: number, daysBack = 8): string[] {
  const keys = new Set<string>();
  for (let d = daysBack - 1; d >= 0; d--) {
    keys.add(utcDay(hourId - d * 24 * 3600));
  }
  return [...keys].sort();
}

function pickSeedBefore(meta: StateMetaPayload | null, hourId: number): SeriesSeed | undefined {
  if (!meta) return undefined;
  if (meta.curr && meta.curr.hourId < hourId) return meta.curr.seed;
  if (meta.prev && meta.prev.hourId < hourId) return meta.prev.seed;
  return undefined;
}

function nextStateMeta(
  meta: StateMetaPayload | null,
  hourId: number,
  seed: SeriesSeed,
): StateMetaPayload {
  const entry: StateMetaEntry = { hourId, seed };
  if (!meta || !meta.curr) {
    return { curr: entry, prev: null };
  }
  if (hourId === meta.curr.hourId) {
    // Re-running the same hour preserves `prev` for idempotency.
    return { curr: entry, prev: meta.prev };
  }
  if (hourId > meta.curr.hourId) {
    return { curr: entry, prev: meta.curr };
  }
  return meta;
}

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
  recordRead(io, snap);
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
    recordRead(io, snap);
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
    recordRead(io, snap);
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
    recordRead(io, snap);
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
  stateDayCacheDir?: string,
): Promise<{
  hours: Array<{ hourId: number; markets: RawMarketRecord[] }>;
  dailyDocs: Map<string, DailyStatePayload>;
  stateMeta: StateMetaPayload | null;
}> {
  const slug = leagueSlug(league);
  const days = recentDayKeys(beforeHourId, 8);
  const metaRef = db.doc(`state_hours/${slug}_meta`);
  const dailyDocs = new Map<string, DailyStatePayload>();
  const hours: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
  const minHour = beforeHourId - count * 3600;
  let stateMeta: StateMetaPayload | null = null;

  const pushDailyPayload = (day: string, payload: DailyStatePayload): void => {
    dailyDocs.set(day, payload);
    for (const row of decodeDailyStateHours(league, payload)) {
      if (row.hourId >= minHour && row.hourId < beforeHourId) {
        hours.push(row);
      }
    }
  };

  if (!stateDayCacheDir) {
    const dayRefs = days.map((d) => db.doc(`state_hours/${slug}_day_${d}`));
    const snaps = await db.getAll(...dayRefs, metaRef);
    recordReads(io, snaps);

    for (let i = 0; i < days.length; i++) {
      const snap = snaps[i]!;
      if (!snap.exists) continue;
      const payload = decodeDocPayload<DailyStatePayload>(snap.data() as Record<string, unknown>);
      if (!payload) continue;
      pushDailyPayload(days[i]!, payload);
    }

    const metaSnap = snaps[days.length]!;
    stateMeta = metaSnap.exists
      ? decodeDocPayload<StateMetaPayload>(metaSnap.data() as Record<string, unknown>)
      : null;
  } else {
    const currentDay = utcDay(beforeHourId);
    const finishedDays = days.filter((d) => d < currentDay);
    const cacheLookups = await Promise.all(
      finishedDays.map(async (day) => ({
        day,
        cached: await readStateDayCache(stateDayCacheDir, league, slug, day),
      })),
    );

    const cachedDays: Array<{ day: string; updatedAtMs: number; payloadGz: Buffer }> = [];
    const uncachedDays: string[] = [];
    for (const row of cacheLookups) {
      if (row.cached) {
        cachedDays.push({ day: row.day, ...row.cached });
      } else {
        uncachedDays.push(row.day);
      }
    }

    const fullRefs = [
      ...uncachedDays.map((d) => db.doc(`state_hours/${slug}_day_${d}`)),
      db.doc(`state_hours/${slug}_day_${currentDay}`),
      metaRef,
    ];
    const [maskSnaps, fullSnaps] = await Promise.all([
      cachedDays.length > 0
        ? db.getAll(
            ...cachedDays.map(({ day }) => db.doc(`state_hours/${slug}_day_${day}`)),
            { fieldMask: ["updatedAtMs"] },
          )
        : Promise.resolve([] as DocumentSnapshot[]),
      db.getAll(...fullRefs),
    ]);
    if (maskSnaps.length > 0) recordReads(io, maskSnaps);
    recordReads(io, fullSnaps);

    const staleDays: string[] = [];
    const cacheWrites: Array<Promise<void>> = [];

    for (let i = 0; i < cachedDays.length; i++) {
      const entry = cachedDays[i]!;
      const maskSnap = maskSnaps[i]!;
      if (!maskSnap.exists) continue;
      const remoteUpdatedAtMs = maskSnap.get("updatedAtMs");
      if (typeof remoteUpdatedAtMs === "number" && remoteUpdatedAtMs === entry.updatedAtMs) {
        try {
          const payload = decodeGz<DailyStatePayload>(entry.payloadGz);
          if (
            payload &&
            payload.dayUtc === entry.day &&
            Array.isArray(payload.ids) &&
            Array.isArray(payload.hours)
          ) {
            pushDailyPayload(entry.day, payload);
            if (io) io.stateDayCacheHits += 1;
            continue;
          }
        } catch {
          // Broken cached payload falls through to full Firestore fetch below.
        }
      }
      staleDays.push(entry.day);
    }

    const handleFullDaySnap = (day: string, snap: DocumentSnapshot, saveToCache: boolean): void => {
      if (!snap.exists) return;
      const data = snap.data() as Record<string, unknown>;
      const payload = decodeDocPayload<DailyStatePayload>(data);
      if (!payload) return;
      pushDailyPayload(day, payload);
      if (saveToCache) {
        if (io) io.stateDayCacheMisses += 1;
        const rawGz = data["payloadGz"];
        const updatedAtMs = data["updatedAtMs"];
        if (typeof updatedAtMs === "number" && (rawGz instanceof Uint8Array || Buffer.isBuffer(rawGz))) {
          cacheWrites.push(writeStateDayCache(stateDayCacheDir, league, slug, day, updatedAtMs, rawGz));
        }
      }
    };

    for (let i = 0; i < uncachedDays.length; i++) {
      handleFullDaySnap(uncachedDays[i]!, fullSnaps[i]!, true);
    }
    handleFullDaySnap(currentDay, fullSnaps[uncachedDays.length]!, false);

    const metaSnap = fullSnaps[uncachedDays.length + 1]!;
    stateMeta = metaSnap.exists
      ? decodeDocPayload<StateMetaPayload>(metaSnap.data() as Record<string, unknown>)
      : null;

    if (staleDays.length > 0) {
      const staleSnaps = await db.getAll(...staleDays.map((d) => db.doc(`state_hours/${slug}_day_${d}`)));
      recordReads(io, staleSnaps);
      for (let i = 0; i < staleDays.length; i++) {
        handleFullDaySnap(staleDays[i]!, staleSnaps[i]!, true);
      }
    }

    cacheWrites.push(pruneStateDayCache(stateDayCacheDir, utcDay(beforeHourId - 10 * 24 * 3600)));
    await Promise.all(cacheWrites);
  }

  // Fill any hour missing from the daily state docs from legacy hourly docs (up to 48h old).
  const haveHours = new Set(hours.map((row) => row.hourId));
  const legacyCount = Math.min(count, 48);
  const legacyRefs = [];
  for (let i = legacyCount; i >= 1; i--) {
    const h = beforeHourId - i * 3600;
    if (!haveHours.has(h)) {
      legacyRefs.push(db.doc(`state_hours/${slug}_${h}`));
    }
  }
  if (legacyRefs.length > 0) {
    const legacySnaps = await db.getAll(...legacyRefs);
    recordReads(io, legacySnaps);
    for (const snap of legacySnaps) {
      if (!snap.exists) continue;
      const d = snap.data() as Record<string, unknown>;
      const tuples = decodeDocPayload<CompactStateTuple[]>(d);
      if (!tuples) continue;
      hours.push({ hourId: d["hourId"] as number, markets: decodeStateMarkets(league, tuples) });
    }
  }

  hours.sort((a, b) => a.hourId - b.hourId);
  return { hours, dailyDocs, stateMeta };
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
    recordReads(io, todaySnaps);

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
      recordReads(io, histSnaps);
      recordReads(io, dailySnaps);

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
    recordRead(io, snap);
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
  stateDayCacheDir?: string;
  // Optional in-run cache of recent state_hours to keep catch-up reads minimal.
  stateCache?: Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>;
  dailyStateCache?: Map<string, DailyStatePayload>;
  stateMetaCache?: Map<string, StateMetaPayload>;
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
  const completedDayWrites: Array<{ league: string; lSlug: string; day: string; payloadGz: Buffer }> = [];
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
      recordReads(io, snaps);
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

    // Load trailing 167 prior hours + state seed (use in-run cache when catching up multiple hours).
    let prior = opts.stateCache?.get(league);
    let stateMeta = opts.stateMetaCache?.get(league) ?? null;
    if (!prior) {
      const loaded = await loadPriorStateHours(
        db,
        league,
        hourId,
        WINDOW_HOURS - 1,
        io,
        opts.stateDayCacheDir,
      );
      prior = loaded.hours;
      stateMeta = loaded.stateMeta;
      if (opts.dailyStateCache) {
        for (const [d, doc] of loaded.dailyDocs) {
          opts.dailyStateCache.set(`${lSlug}_${d}`, doc);
        }
      }
      if (opts.stateMetaCache && stateMeta) {
        opts.stateMetaCache.set(league, stateMeta);
      }
    } else {
      prior = prior.filter((p) => p.hourId < hourId && p.hourId >= hourId - (WINDOW_HOURS - 1) * 3600);
    }

    const fullWindow = [...prior, { hourId, markets: leagueMarkets }];
    const seed = pickSeedBefore(stateMeta, hourId);
    const { snapshots: series, state: endSeed } = computeLeagueSeriesWithSeed(
      fullWindow,
      league,
      getTrustThresholds(league),
      seed,
      seed ? { evaluateFromHourId: hourId } : undefined,
    );
    const latestSnap: HourLeagueSnapshot = series[series.length - 1]!;
    opts.stateCache?.set(
      league,
      fullWindow.slice(-(WINDOW_HOURS - 1)),
    );

    const updatedMeta = nextStateMeta(stateMeta, hourId, endSeed);
    opts.stateMetaCache?.set(league, updatedMeta);

    // Load previous latest doc to retain 48h anchor sparklines with 1 read.
    let prevLatest: LatestDocPayload | null = opts.latestCache?.get(league) ?? null;
    if (!prevLatest) {
      const prevSnap = await db.doc(`latest/${lSlug}`).get();
      recordRead(io, prevSnap);
      if (prevSnap.exists) {
        prevLatest = decodeDocPayload<LatestDocPayload>(prevSnap.data() as Record<string, unknown>);
      }
    }

    // 1. Daily state doc + rolling seed meta (compact interned tuples, gzip Bytes).
    const compactState = encodeStateMarkets(leagueMarkets);
    const dayKey = `${lSlug}_${day}`;
    let dayState: DailyStatePayload | null = opts.dailyStateCache?.get(dayKey) ?? null;
    if (!dayState) {
      const daySnap = await db.doc(`state_hours/${lSlug}_day_${day}`).get();
      recordRead(io, daySnap);
      if (daySnap.exists) {
        dayState = decodeDocPayload<DailyStatePayload>(daySnap.data() as Record<string, unknown>);
      }
    }
    const nextDayState = upsertDailyStateHour(dayState, day, hourId, compactState);
    const nextDayGz = encodeGz(nextDayState);
    opts.dailyStateCache?.set(dayKey, nextDayState);
    if (opts.stateDayCacheDir && new Date(hourId * 1000).getUTCHours() === 23) {
      completedDayWrites.push({ league, lSlug, day, payloadGz: nextDayGz });
    }
    ops.push({
      refPath: `state_hours/${lSlug}_day_${day}`,
      data: {
        dayUtc: day,
        hourId: dayEndHourId(day),
        league,
        updatedAtMs: nowMs,
        payloadGz: nextDayGz,
      },
    });
    ops.push({
      refPath: `state_hours/${lSlug}_meta`,
      data: {
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(updatedMeta),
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

  if (opts.stateDayCacheDir && completedDayWrites.length > 0) {
    await Promise.all([
      ...completedDayWrites.map((w) =>
        writeStateDayCache(opts.stateDayCacheDir!, w.league, w.lSlug, w.day, nowMs, w.payloadGz),
      ),
      pruneStateDayCache(opts.stateDayCacheDir, utcDay(hourId - 10 * 24 * 3600)),
    ]);
  }

  const metaRef = db.doc("meta/collector");
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(metaRef);
    recordRead(io, snap);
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
    recordReads(io, oldSnaps.docs, 1);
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
  stateDayCacheDir?: string,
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

    const loaded = await loadPriorStateHours(
      db,
      league,
      hourId,
      WINDOW_HOURS - 1,
      io,
      stateDayCacheDir,
    );
    const seed = pickSeedBefore(loaded.stateMeta, hourId);
    const { snapshots: series } = computeLeagueSeriesWithSeed(
      [...loaded.hours, { hourId, markets: leagueMarkets }],
      league,
      getTrustThresholds(league),
      seed,
      seed ? { evaluateFromHourId: hourId } : undefined,
    );
    const snap = series[series.length - 1]!;

    const existingDay = loaded.dailyDocs.get(day) ?? null;
    const nextDay = upsertDailyStateHour(existingDay, day, hourId, encodeStateMarkets(leagueMarkets));
    ops.push({
      refPath: `state_hours/${lSlug}_day_${day}`,
      data: {
        dayUtc: day,
        hourId: dayEndHourId(day),
        league,
        updatedAtMs: nowMs,
        payloadGz: encodeGz(nextDay),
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
      recordReads(io, histSnaps);
      recordReads(io, dailySnaps);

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
    stateDayCacheDir?: string;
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
      const ok = await backfillSingleGapHour(
        db,
        gap.hourId,
        res.data,
        opts.leagues,
        nowMs,
        opts.io,
        opts.stateDayCacheDir,
      );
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
  stateDayCacheDir?: string;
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
  const dailyStateCache = new Map<string, DailyStatePayload>();
  const stateMetaCache = new Map<string, StateMetaPayload>();
  const latestCache = new Map<string, LatestDocPayload>();
  const todayCache = new Map<string, TodayCategoryPayload>();

  try {
    if (!opts.skipGapRetries) {
      const retried = await retryDueGaps(db, {
        leagues: opts.leagues,
        fetchHour: opts.fetchHour,
        nowMs,
        io,
        stateDayCacheDir: opts.stateDayCacheDir,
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
        stateDayCacheDir: opts.stateDayCacheDir,
        stateCache,
        dailyStateCache,
        stateMetaCache,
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
