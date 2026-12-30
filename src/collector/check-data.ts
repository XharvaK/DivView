import type { Firestore } from "firebase-admin/firestore";
import {
  decodeDocPayload,
  type CollectorMeta,
  type DailyItemPayload,
  type HistoryMonthPayload,
  type LatestDocPayload,
  type TodayCategoryPayload,
} from "./schema.ts";

export interface IntegrityReport {
  ok: boolean;
  duplicateHours: string[];
  missingHoursUnnoted: string[];
  zeroOrNegativePrices: string[];
  hoursChecked: number;
  readsUsed: number;
}

function checkExtendedTuple(
  loc: string,
  tuple: readonly (number | null)[],
  zeroOrNegativePrices: string[],
): void {
  if (tuple[0] !== null && tuple[0] !== undefined && tuple[0] <= 0) {
    zeroOrNegativePrices.push(`${loc} pEx=${tuple[0]}`);
  }
  for (let i = 6; i < tuple.length; i += 2) {
    const p = tuple[i];
    const v = tuple[i + 1];
    if (p !== null && p !== undefined && p <= 0) {
      zeroOrNegativePrices.push(`${loc} ext[${i}]=${p}`);
    }
    if (v !== null && v !== undefined && v < 0) {
      zeroOrNegativePrices.push(`${loc} vol[${i + 1}]=${v}`);
    }
  }
}

export async function checkStoredData(db: Firestore): Promise<IntegrityReport> {
  const duplicateHours: string[] = [];
  const missingHoursUnnoted: string[] = [];
  const zeroOrNegativePrices: string[] = [];
  const seenHoursAll = new Set<number>();

  let readsUsed = 0;

  const metaSnap = await db.doc("meta/collector").get();
  readsUsed += 1;
  const meta = (metaSnap.exists ? metaSnap.data() : {}) as Partial<CollectorMeta>;
  const notedGaps = new Set<number>((meta.gaps ?? []).map((g) => g.hourId));

  // Check latest docs
  const latestSnaps = await db.collection("latest").get();
  readsUsed += latestSnaps.size;
  for (const doc of latestSnaps.docs) {
    const payload = decodeDocPayload<LatestDocPayload>(doc.data() as Record<string, unknown>);
    if (!payload) continue;
    for (const [k, a] of Object.entries(payload.anchors)) {
      if (k === "triGapPct") continue;
      if (typeof a === "object" && a && a.p !== null && a.p <= 0) {
        zeroOrNegativePrices.push(`latest/${doc.id} anchor.${k}=${a.p}`);
      }
    }
    for (const item of payload.items) {
      if (item.pEx !== null && item.pEx <= 0) {
        zeroOrNegativePrices.push(`latest/${doc.id} ${item.id} pEx=${item.pEx}`);
      }
      if (item.pDiv !== null && item.pDiv <= 0) {
        zeroOrNegativePrices.push(`latest/${doc.id} ${item.id} pDiv=${item.pDiv}`);
      }
      if (item.pC !== null && item.pC <= 0) {
        zeroOrNegativePrices.push(`latest/${doc.id} ${item.id} pC=${item.pC}`);
      }
    }
  }

  // Check today docs
  const todaySnaps = await db.collection("today").get();
  readsUsed += todaySnaps.size;
  for (const doc of todaySnaps.docs) {
    const payload = decodeDocPayload<TodayCategoryPayload>(doc.data() as Record<string, unknown>);
    if (!payload) continue;
    for (const [itemId, hourMap] of Object.entries(payload.items)) {
      const seen = new Set<number>();
      for (const [hKey, tuple] of Object.entries(hourMap)) {
        const h = Number(hKey);
        if (seen.has(h)) duplicateHours.push(`today/${doc.id} ${itemId} h=${hKey}`);
        seen.add(h);
        seenHoursAll.add(h);
        checkExtendedTuple(`today/${doc.id} ${itemId} h=${hKey}`, tuple, zeroOrNegativePrices);
      }
    }
  }

  // Check history docs
  const histSnaps = await db.collection("history").get();
  readsUsed += histSnaps.size;
  for (const doc of histSnaps.docs) {
    const payload = decodeDocPayload<HistoryMonthPayload>(doc.data() as Record<string, unknown>);
    if (!payload) continue;
    const seen = new Set<number>();
    for (const [hKey, tuple] of Object.entries(payload.hours)) {
      const h = Number(hKey);
      if (seen.has(h)) duplicateHours.push(`history/${doc.id} h=${hKey}`);
      seen.add(h);
      seenHoursAll.add(h);
      checkExtendedTuple(`history/${doc.id} h=${hKey}`, tuple, zeroOrNegativePrices);
    }
  }

  // Check daily docs
  const dailySnaps = await db.collection("daily").get();
  readsUsed += dailySnaps.size;
  for (const doc of dailySnaps.docs) {
    const payload = decodeDocPayload<DailyItemPayload>(doc.data() as Record<string, unknown>);
    if (!payload) continue;
    for (const [dKey, tuple] of Object.entries(payload.days)) {
      if (tuple[1] !== null && tuple[1] <= 0) {
        zeroOrNegativePrices.push(`daily/${doc.id} d=${dKey} pEx=${tuple[1]}`);
      }
    }
  }

  // Check continuity across [minHour .. lastFinishedHour]
  if (seenHoursAll.size > 0 && typeof meta.lastFinishedHour === "number") {
    const minH = Math.min(...seenHoursAll);
    const maxH = meta.lastFinishedHour;
    for (let h = minH; h <= maxH; h += 3600) {
      if (!seenHoursAll.has(h) && !notedGaps.has(h)) {
        missingHoursUnnoted.push(String(h));
      }
    }
  }

  return {
    ok:
      duplicateHours.length === 0 &&
      missingHoursUnnoted.length === 0 &&
      zeroOrNegativePrices.length === 0,
    duplicateHours,
    missingHoursUnnoted,
    zeroOrNegativePrices,
    hoursChecked: seenHoursAll.size,
    readsUsed,
  };
}
