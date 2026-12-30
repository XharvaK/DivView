import { gunzipSync, gzipSync } from "node:zlib";
import { buildSlugMap } from "../shared/slugs.ts";
import {
  ANCHOR_IDS,
  type AnchorId,
  type HourLeagueSnapshot,
  type MarketKey,
  type RawHourResponse,
  type RawMarketRecord,
} from "../shared/types.ts";
import {
  FLAG_MULTI_MARKET,
  FLAG_SHIFTED,
  FLAG_UNUSUAL,
  FLAG_UNUSUAL_C,
  FLAG_UNUSUAL_D,
  FLAG_UNUSUAL_E,
  MARKET_INDEX,
  convertChange,
  marketView,
  type AnchorQuotes,
  type HourTuple,
  type LatestMarketTuple,
} from "../shared/units.ts";

export {
  FLAG_MULTI_MARKET,
  FLAG_SHIFTED,
  FLAG_UNUSUAL,
  FLAG_UNUSUAL_C,
  FLAG_UNUSUAL_D,
  FLAG_UNUSUAL_E,
  type HourTuple,
  type LatestMarketTuple,
};

export type ItemCategory =
  | "currency"
  | "omens"
  | "essences"
  | "soulcores"
  | "fragments"
  | "gems"
  | "other";

export const ALL_CATEGORIES: readonly ItemCategory[] = [
  "currency",
  "omens",
  "essences",
  "soulcores",
  "fragments",
  "gems",
  "other",
];

export const CATEGORY_TO_CODE: Readonly<Record<ItemCategory, number>> = {
  currency: 0,
  omens: 1,
  essences: 2,
  soulcores: 3,
  fragments: 4,
  gems: 5,
  other: 6,
};

export interface ItemMeta {
  name: string;
  itemClass: string;
}

// Item sparklines dropped (Design C does not draw them on start-page rows).
export interface CompactItemLatest {
  id: string;
  s: string; // unique URL slug
  n: string; // display name
  cat: number; // CATEGORY_TO_CODE
  pEx: number | null;
  pDiv: number | null;
  pC: number | null;
  c24: number | null;
  vDiv: number;
  u: number;
  anc: "d" | "c" | "e";
  t: "s" | "t" | "g"; // solid, thin, gap
  un?: 1; // unusual (>5x or <0.2x 24h median)
  sh?: 1; // anchor shifted
  age?: number; // gap age hours
  dm?: number; // direct market bitmask (1=d, 2=c, 4=e; >=80% traded in trailing 168h)
  m?: Array<LatestMarketTuple | null>; // [d, c, e] direct quotes (trailing nulls trimmed)
}

export interface LatestDocPayload {
  hourId: number;
  league: string;
  anchors: {
    divEx: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    chaosEx: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    divC: { p: number | null; c24: number | null; vDiv: number; spk: Array<number | null> };
    triGapPct: number | null;
  };
  movers: {
    up: Array<{ id: string; c24: number; pEx: number }>;
    down: Array<{ id: string; c24: number; pEx: number }>;
  };
  counts: { solid: number; thin: number; gap: number; unusual: number };
  items: CompactItemLatest[];
}

export interface TodayCategoryPayload {
  dayUtc: string; // YYYY-MM-DD
  league: string;
  category: ItemCategory;
  // Map itemId -> { [hourId]: HourTuple }
  items: Record<string, Record<string, HourTuple>>;
}

export interface HistoryMonthPayload {
  month: string; // YYYY-MM
  league: string;
  itemId: string;
  // Map hourId -> HourTuple (no duplicates guaranteed by map key)
  hours: Record<string, HourTuple>;
}

// [dayUtc, avgPriceEx, sumVolDiv, sumUnits, solidHours, gapHours]
export type DailyTuple = [string, number | null, number, number, number, number];

export interface DailyItemPayload {
  league: string;
  itemId: string;
  days: Record<string, DailyTuple>;
}

export interface CollectorGapNote {
  hourId: number;
  reason: string;
  firstSeenUtc: string;
  lastRetryUtc: string;
  attempts: number;
  resolved?: boolean;
}

export interface CollectorMeta {
  lastFinishedHour: number | null;
  lastFlushedDay: string | null;
  lastRunUtc: string | null;
  lastError: string | null;
  gaps: CollectorGapNote[];
  lockOwner: string | null;
  lockExpiresAtMs: number | null;
}

export const ANCHOR_SET: ReadonlySet<string> = new Set<string>([
  ANCHOR_IDS.DIVINE,
  ANCHOR_IDS.EXALTED,
  ANCHOR_IDS.CHAOS,
]);

export function encodeGz(obj: unknown): Buffer {
  return gzipSync(Buffer.from(JSON.stringify(obj), "utf8"), { level: 9 });
}

export function decodeGz<T>(raw: Buffer | Uint8Array): T {
  const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
  return JSON.parse(gunzipSync(buf).toString("utf8")) as T;
}

export function decodeDocPayload<T>(data: Record<string, unknown> | undefined): T | null {
  if (!data) return null;
  const gz = data["payloadGz"];
  if (gz instanceof Uint8Array || Buffer.isBuffer(gz)) {
    return decodeGz<T>(gz);
  }
  const str = data["payload"];
  if (typeof str === "string") {
    return JSON.parse(str) as T;
  }
  return null;
}

export function leagueSlug(league: string): string {
  return league.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function itemDocSlug(itemId: string): string {
  return itemId.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 120);
}

export function anchorCode(id: AnchorId): "d" | "c" | "e" {
  if (id === ANCHOR_IDS.DIVINE) return "d";
  if (id === ANCHOR_IDS.CHAOS) return "c";
  return "e";
}

export function anchorNum(id: AnchorId): 0 | 1 | 2 {
  if (id === ANCHOR_IDS.DIVINE) return 0;
  if (id === ANCHOR_IDS.CHAOS) return 1;
  return 2;
}

export function utcDay(hourId: number): string {
  return new Date(hourId * 1000).toISOString().slice(0, 10);
}

export function utcMonth(hourId: number): string {
  return new Date(hourId * 1000).toISOString().slice(0, 7);
}

export function roundSig(v: number | null, sig = 5): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  if (v <= 0) return null;
  return Number(v.toPrecision(sig));
}

export function roundVol(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 100) return Math.round(v);
  if (v >= 10) return Number(v.toFixed(1));
  return Number(v.toFixed(2));
}

export function roundPct(v: number | null): number | null {
  if (v === null || !Number.isFinite(v)) return null;
  return Number(v.toFixed(1));
}

export function classifyCategory(itemId: string, itemClass = ""): ItemCategory {
  if (itemClass === "Omen" || itemId.includes("/Omen")) return "omens";
  if (itemClass === "SoulCore" || itemId.includes("/SoulCores/")) return "soulcores";
  if (
    itemClass === "MapFragment" ||
    itemClass === "Breachstone" ||
    itemClass === "PinnacleKeyStackable" ||
    itemClass === "VaultKey" ||
    itemClass === "ExpeditionLogbook" ||
    itemId.includes("Logbook")
  ) {
    return "fragments";
  }
  if (itemClass.includes("Gem") || itemId.includes("/Gems/")) return "gems";
  if (itemId.includes("Essence")) return "essences";
  if (
    itemClass === "StackableCurrency" ||
    itemClass === "AtlasCurrency" ||
    itemId.includes("/Currency/")
  ) {
    return "currency";
  }
  return "other";
}

export function validateHourResponse(
  hourId: number,
  raw: unknown,
  requiredLeagues: readonly string[],
): { ok: true; data: RawHourResponse } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, reason: "response is not an object" };
  }
  const obj = raw as Record<string, unknown>;
  const nextId = Number(obj["next_change_id"]);
  if (!Number.isFinite(nextId)) {
    return { ok: false, reason: "missing or non-numeric next_change_id" };
  }
  if (nextId === hourId) {
    return { ok: false, reason: "end-of-stream (next_change_id === hourId)" };
  }
  const markets = obj["markets"];
  if (!Array.isArray(markets) || markets.length === 0) {
    return { ok: false, reason: "markets is missing or empty" };
  }

  let matchedLeague = false;
  const reqSet = new Set(requiredLeagues);
  for (const m of markets) {
    if (!m || typeof m !== "object") {
      return { ok: false, reason: "market entry is not an object" };
    }
    const rec = m as Record<string, unknown>;
    if (
      typeof rec["league"] !== "string" ||
      !Array.isArray(rec["market_pair"]) ||
      rec["market_pair"].length !== 2 ||
      !rec["volume_traded"] ||
      typeof rec["volume_traded"] !== "object"
    ) {
      return { ok: false, reason: "market record has invalid shape" };
    }
    if (reqSet.has(rec["league"])) {
      matchedLeague = true;
    }
  }

  if (!matchedLeague) {
    return {
      ok: false,
      reason: `none of required leagues (${requiredLeagues.join(", ")}) present`,
    };
  }
  return { ok: true, data: raw as RawHourResponse };
}

export function filterLeagueMarkets(
  markets: readonly RawMarketRecord[],
  league: string,
): RawMarketRecord[] {
  return markets.filter((m) => m.league === league);
}

function pctChange(curr: number | null, prev: number | null | undefined): number | null {
  if (curr === null || prev == null || prev <= 0 || !Number.isFinite(curr) || !Number.isFinite(prev)) {
    return null;
  }
  return Number((((curr / prev) - 1) * 100).toFixed(2));
}

const MARKET_KEYS: readonly MarketKey[] = ["d", "c", "e"];
const UNUSUAL_BIT: Readonly<Record<MarketKey, number>> = {
  d: FLAG_UNUSUAL_D,
  c: FLAG_UNUSUAL_C,
  e: FLAG_UNUSUAL_E,
};

export function buildHourTupleForItem(snap: HourLeagueSnapshot, itemId: string): HourTuple | null {
  const it = snap.items[itemId];
  const gap = snap.gaps[itemId];
  if (!it && !gap) return null;

  // Rule 6: the three orbs against each other keep their original 6-tuple format.
  if (ANCHOR_SET.has(itemId)) {
    if (it) {
      const flags = (it.isUnusual ? FLAG_UNUSUAL : 0) | (it.anchorChanged ? FLAG_SHIFTED : 0);
      return [
        roundSig(it.priceInExalted, 5),
        Number((it.volumeInDivine ?? 0).toFixed(2)),
        it.itemVolume,
        it.trust === "solid" ? 2 : 1,
        anchorNum(it.sourceAnchor),
        flags,
      ];
    }
    return [null, 0, 0, 0, anchorNum(gap!.selectedAnchor), gap!.anchorChanged ? FLAG_SHIFTED : 0];
  }

  const itemMarkets = snap.marketsByItem?.[itemId] ?? {};
  let flags = FLAG_MULTI_MARKET;
  if (it) {
    if (it.isUnusual) flags |= FLAG_UNUSUAL;
    if (it.anchorChanged) flags |= FLAG_SHIFTED;
  } else if (gap?.anchorChanged) {
    flags |= FLAG_SHIFTED;
  }
  for (const mk of MARKET_KEYS) {
    if (itemMarkets[mk]?.isUnusual) flags |= UNUSUAL_BIT[mk];
  }

  const base: HourTuple = it
    ? [
        roundSig(it.priceInExalted, 5),
        roundVol(it.volumeInDivine ?? 0),
        it.itemVolume,
        it.trust === "solid" ? 2 : 1,
        anchorNum(it.sourceAnchor),
        flags,
      ]
    : [null, 0, 0, 0, anchorNum(gap!.selectedAnchor), flags];

  const ext: Array<number | null> = [];
  for (const mk of MARKET_KEYS) {
    const pm = itemMarkets[mk];
    if (pm) {
      ext.push(roundSig(pm.price, 5), roundVol(pm.volumeInDivine ?? 0));
    } else {
      ext.push(null, null);
    }
  }
  while (ext.length > 0 && ext[ext.length - 1] === null) ext.pop();
  return [...base, ...ext] as HourTuple;
}

export function buildLatestPayload(
  series: readonly HourLeagueSnapshot[],
  itemsMeta: Record<string, ItemMeta>,
  prevLatest: LatestDocPayload | null = null,
): LatestDocPayload {
  const latest = series[series.length - 1]!;
  const prev24 = series.find((s) => s.hourId === latest.hourId - 24 * 3600) ?? null;

  const anchorDivEx = latest.anchors.divineInExalted?.priceInAnchor ?? null;
  const anchorChaosEx = latest.anchors.chaosInExalted?.priceInAnchor ?? null;
  const anchorDivC = latest.anchors.divineInChaos?.priceInAnchor ?? null;

  const anchorQuotes: AnchorQuotes = {
    divEx: {
      p: roundSig(anchorDivEx, 5),
      c24: pctChange(anchorDivEx, prev24?.anchors.divineInExalted?.priceInAnchor),
      vDiv: latest.anchors.divineInExalted?.itemVolume ?? 0,
    },
    chaosEx: {
      p: roundSig(anchorChaosEx, 5),
      c24: pctChange(anchorChaosEx, prev24?.anchors.chaosInExalted?.priceInAnchor),
      vDiv: Number((latest.anchors.chaosInExalted?.volumeInDivine ?? 0).toFixed(0)),
    },
    divC: {
      p: roundSig(anchorDivC, 5),
      c24: pctChange(anchorDivC, prev24?.anchors.divineInChaos?.priceInAnchor),
      vDiv: latest.anchors.divineInChaos?.itemVolume ?? 0,
    },
  };

  const appendAnchorSpk = (
    prevArr: Array<number | null> | undefined,
    prevHour: number | undefined,
    currVal: number | null,
    fromSeries: Array<number | null>,
  ): Array<number | null> => {
    if (prevArr && prevHour !== undefined && prevHour === latest.hourId - 3600) {
      return [...prevArr, roundSig(currVal, 4)].slice(-48);
    }
    if (prevArr && prevHour !== undefined && prevHour === latest.hourId) {
      return [...prevArr.slice(0, -1), roundSig(currVal, 4)].slice(-48);
    }
    return fromSeries.slice(-48);
  };

  const allIds = new Set<string>();
  for (const id of Object.keys(latest.items)) allIds.add(id);
  for (const id of Object.keys(latest.gaps)) allIds.add(id);

  const items: CompactItemLatest[] = [];
  const movers: Array<{ id: string; c24: number; pEx: number }> = [];
  let solid = 0;
  let thin = 0;
  let gapCount = 0;
  let unusual = 0;

  const slugMap = buildSlugMap(itemsMeta);
  for (const id of [...allIds].sort()) {
    const it = latest.items[id];
    const gap = latest.gaps[id];
    const meta = itemsMeta[id];
    const name = meta?.name ?? id;
    const slug = slugMap[id] ?? id.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    const cat = CATEGORY_TO_CODE[classifyCategory(id, meta?.itemClass)];
    const isOrb = ANCHOR_SET.has(id);

    if (isOrb && it) {
      const p24 = prev24?.items[id];
      const c24 = pctChange(it.priceInExalted, p24?.priceInExalted);
      const row: CompactItemLatest = {
        id,
        s: slug,
        n: name,
        cat,
        pEx: roundSig(it.priceInExalted, 5),
        pDiv: roundSig(it.priceInDivine, 5),
        pC: roundSig(it.priceInChaos, 5),
        c24,
        vDiv: Number((it.volumeInDivine ?? 0).toFixed(2)),
        u: it.itemVolume,
        anc: anchorCode(it.sourceAnchor),
        t: it.trust === "solid" ? "s" : "t",
      };
      if (it.isUnusual) row.un = 1;
      if (it.anchorChanged) row.sh = 1;
      items.push(row);
      continue;
    }

    const mainAnchor = it ? it.sourceAnchor : gap!.selectedAnchor;
    const mainKey = anchorCode(mainAnchor);
    const dm = latest.directMaskByItem?.[id] ?? 0;
    const itemMarkets = latest.marketsByItem?.[id] ?? {};
    const prevMarkets = prev24?.marketsByItem?.[id] ?? {};
    const lastKnownM = latest.lastKnownByItemMarket?.[id] ?? {};

    const m: Array<LatestMarketTuple | null> = MARKET_KEYS.map((mk) => {
      const pm = itemMarkets[mk];
      if (pm) {
        const prevPm = prevMarkets[mk];
        const mc24 =
          !pm.isUnusual && prevPm && !prevPm.isUnusual
            ? roundPct((pm.price / prevPm.price - 1) * 100)
            : null;
        const trustCode: 1 | 2 = pm.trust === "solid" ? 2 : 1;
        const vol = roundVol(pm.volumeInDivine ?? 0);
        return pm.isUnusual
          ? [roundSig(pm.price, 5), mc24, vol, trustCode, 1]
          : [roundSig(pm.price, 5), mc24, vol, trustCode];
      }
      const lk = lastKnownM[mk];
      if (lk) {
        return [roundSig(lk.price, 5), null, 0, 0, 0, lk.ageHours];
      }
      return null;
    });
    while (m.length > 0 && m[m.length - 1] === null) m.pop();

    const mainTuple = m[MARKET_INDEX[mainKey]] ?? null;
    const mainC24Direct = mainTuple && mainTuple[3] !== 0 ? mainTuple[1] : null;
    const mainC24Ex = convertChange(mainC24Direct, mainKey, "ex", anchorQuotes);

    const stub = {
      id,
      pEx: null,
      pDiv: null,
      pC: null,
      c24: mainC24Ex !== null ? roundPct(mainC24Ex) : null,
      anc: mainKey,
      dm,
      m,
    };
    const vEx = marketView(stub, "ex", anchorQuotes);
    const vDiv = marketView(stub, "div", anchorQuotes);
    const vC = marketView(stub, "chaos", anchorQuotes);

    const pEx = roundSig(
      vEx.price ?? it?.priceInExalted ?? gap?.lastKnown?.priceInExalted ?? null,
      5,
    );
    const pDiv = roundSig(
      vDiv.price ?? it?.priceInDivine ?? gap?.lastKnown?.priceInDivine ?? null,
      5,
    );
    const pC = roundSig(
      vC.price ?? it?.priceInChaos ?? gap?.lastKnown?.priceInChaos ?? null,
      5,
    );

    if (it) {
      if (it.trust === "solid") solid++;
      else thin++;
      if (it.isUnusual) unusual++;

      const row: CompactItemLatest = {
        id,
        s: slug,
        n: name,
        cat,
        pEx,
        pDiv,
        pC,
        c24: mainC24Ex !== null ? roundPct(mainC24Ex) : null,
        vDiv: roundVol(it.volumeInDivine ?? 0),
        u: it.itemVolume,
        anc: mainKey,
        t: it.trust === "solid" ? "s" : "t",
        dm,
        m,
      };
      if (it.isUnusual) row.un = 1;
      if (it.anchorChanged) row.sh = 1;
      items.push(row);

      // Movers use the exact same displayed market and unit shown on the start page.
      const homeUnit = (pDiv ?? 0) >= 1 ? "div" : "ex";
      const mv = marketView(row, homeUnit, anchorQuotes);
      const prevHome = prevMarkets[mv.source];
      if (
        mv.trust === "s" &&
        !mv.unusual &&
        prevHome?.trust === "solid" &&
        !prevHome.isUnusual &&
        mv.c24 !== null &&
        pEx !== null
      ) {
        movers.push({ id, c24: roundPct(mv.c24)!, pEx });
      }
    } else if (gap) {
      gapCount++;
      const row: CompactItemLatest = {
        id,
        s: slug,
        n: name,
        cat,
        pEx,
        pDiv,
        pC,
        c24: null,
        vDiv: 0,
        u: 0,
        anc: mainKey,
        t: "g",
        dm,
        m,
      };
      if (gap.anchorChanged) row.sh = 1;
      if (gap.lastKnown) row.age = gap.lastKnown.ageHours;
      items.push(row);
    }
  }

  return {
    hourId: latest.hourId,
    league: latest.league,
    anchors: {
      divEx: {
        ...anchorQuotes.divEx,
        spk: appendAnchorSpk(
          prevLatest?.anchors.divEx.spk,
          prevLatest?.hourId,
          anchorDivEx,
          series.map((s) => roundSig(s.anchors.divineInExalted?.priceInAnchor ?? null, 4)),
        ),
      },
      chaosEx: {
        ...anchorQuotes.chaosEx,
        spk: appendAnchorSpk(
          prevLatest?.anchors.chaosEx.spk,
          prevLatest?.hourId,
          anchorChaosEx,
          series.map((s) => roundSig(s.anchors.chaosInExalted?.priceInAnchor ?? null, 4)),
        ),
      },
      divC: {
        ...anchorQuotes.divC,
        spk: appendAnchorSpk(
          prevLatest?.anchors.divC.spk,
          prevLatest?.hourId,
          anchorDivC,
          series.map((s) => roundSig(s.anchors.divineInChaos?.priceInAnchor ?? null, 4)),
        ),
      },
      triGapPct:
        latest.anchors.triangleGapPct !== null
          ? Number(latest.anchors.triangleGapPct.toFixed(2))
          : null,
    },
    movers: {
      up: [...movers].sort((a, b) => b.c24 - a.c24).slice(0, 6),
      down: [...movers].sort((a, b) => a.c24 - b.c24).slice(0, 6),
    },
    counts: { solid, thin, gap: gapCount, unusual },
    items,
  };
}
