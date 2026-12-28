import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeLeagueHour, getTrustThresholds } from "../shared/pricing.ts";
import {
  ANCHOR_IDS,
  type AnchorId,
  type HourLeagueSnapshot,
  type RawHourResponse,
  type RawMarketRecord,
  type TrustThresholds,
} from "../shared/types.ts";
import {
  ITEMS_OUT_PATH,
  LEAGUES,
  PHASE1_META_PATH,
  RAW_GGG_DIR,
  RAW_POENINJA_DIR,
} from "./config.ts";
import type { SavedHttpMeta } from "./http.ts";

interface ItemMeta {
  name: string;
  itemClass: string;
}

interface Phase1Meta {
  fetchedAtUtc: string;
  latestHour: number;
  latestHourUtc: string;
  startHour48: number;
  startHour48Utc: string;
  latestHourRawBytes: number;
  latestHourGzipBytes: number;
  observedLeagues: string[];
  leagueStarts: Array<{
    league: string;
    firstMarketHour: number | null;
    firstMarketHourUtc: string | null;
    firstTradedHour: number | null;
    firstTradedHourUtc: string | null;
  }>;
}

interface PoeNinjaLine {
  id: string;
  primaryValue: number;
  volumePrimaryValue: number;
  maxVolumeCurrency: string;
  maxVolumeRate: number;
  sparkline?: { totalChange?: number; data?: number[] };
}

interface PoeNinjaItem {
  id: string;
  name: string;
  category: string;
  detailsId: string;
}

interface PoeNinjaOverview {
  core: {
    items: PoeNinjaItem[];
    rates: Record<string, number>;
    primary: string;
    secondary: string;
  };
  lines: PoeNinjaLine[];
  items: PoeNinjaItem[];
}

interface BucketDef {
  label: string;
  min: number;
  max: number;
}

const DIV_VOL_BUCKETS: BucketDef[] = [
  { label: "<0.1", min: 0, max: 0.1 },
  { label: "0.1-0.25", min: 0.1, max: 0.25 },
  { label: "0.25-0.5", min: 0.25, max: 0.5 },
  { label: "0.5-1", min: 0.5, max: 1 },
  { label: "1-2", min: 1, max: 2 },
  { label: "2-5", min: 2, max: 5 },
  { label: "5-10", min: 5, max: 10 },
  { label: "10-25", min: 10, max: 25 },
  { label: "25-100", min: 25, max: 100 },
  { label: "100+", min: 100, max: Infinity },
];

const EX_VOL_BUCKETS: BucketDef[] = [
  { label: "<10", min: 0, max: 10 },
  { label: "10-50", min: 10, max: 50 },
  { label: "50-150", min: 50, max: 150 },
  { label: "150-500", min: 150, max: 500 },
  { label: "500-1500", min: 500, max: 1500 },
  { label: "1500-5000", min: 1500, max: 5000 },
  { label: "5000-20000", min: 5000, max: 20000 },
  { label: "20000+", min: 20000, max: Infinity },
];

const UNIT_BUCKETS: BucketDef[] = [
  { label: "1", min: 1, max: 2 },
  { label: "2-5", min: 2, max: 5 },
  { label: "5-10", min: 5, max: 10 },
  { label: "10-25", min: 10, max: 25 },
  { label: "25-100", min: 25, max: 100 },
  { label: "100+", min: 100, max: Infinity },
];

function quantile(sorted: number[], q: number): number | null {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  const vLo = sorted[lo]!;
  const vHi = sorted[hi]!;
  return vLo + (vHi - vLo) * (pos - lo);
}

function summarize(values: number[]): {
  n: number;
  median: number | null;
  p75: number | null;
  p90: number | null;
} {
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length,
    median: quantile(s, 0.5),
    p75: quantile(s, 0.75),
    p90: quantile(s, 0.9),
  };
}

function bucketStats(
  samples: Array<{ x: number; err: number }>,
  defs: BucketDef[],
): Array<{
  label: string;
  n: number;
  median: number | null;
  p75: number | null;
  p90: number | null;
}> {
  return defs.map((def) => {
    const vals = samples
      .filter((s) => s.x >= def.min && s.x < def.max)
      .map((s) => s.err);
    return { label: def.label, ...summarize(vals) };
  });
}

function anchorShort(id: AnchorId): string {
  if (id === ANCHOR_IDS.DIVINE) return "div";
  if (id === ANCHOR_IDS.EXALTED) return "ex";
  return "chaos";
}

function quoteToEx(
  priceInAnchor: number,
  anchorId: AnchorId,
  divInEx: number | null,
  chaosInEx: number | null,
): number | null {
  if (anchorId === ANCHOR_IDS.EXALTED) return priceInAnchor;
  if (anchorId === ANCHOR_IDS.DIVINE) return divInEx !== null ? priceInAnchor * divInEx : null;
  return chaosInEx !== null ? priceInAnchor * chaosInEx : null;
}

function fmt(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "-";
  return n.toFixed(digits);
}

function hourLabel(hourId: number): string {
  return new Date(hourId * 1000).toISOString().slice(0, 16).replace("T", " ");
}

async function loadHour(hourId: number): Promise<RawHourResponse> {
  return JSON.parse(
    await readFile(path.join(RAW_GGG_DIR, `${hourId}.json`), "utf8"),
  ) as RawHourResponse;
}

function analyzeLeagueCurves(
  snapshots: HourLeagueSnapshot[],
  refMinVolDiv: number,
) {
  const anchorSet = new Set<string>([
    ANCHOR_IDS.DIVINE,
    ANCHOR_IDS.EXALTED,
    ANCHOR_IDS.CHAOS,
  ]);

  const h2hByDivVolExPrice: Array<{ x: number; err: number }> = [];
  const h2hByDivVolDivPrice: Array<{ x: number; err: number }> = [];
  const h2hByExVolExPrice: Array<{ x: number; err: number }> = [];
  const h2hByUnitsExPrice: Array<{ x: number; err: number }> = [];
  const h2hByDivVolSameAnchor: Array<{ x: number; err: number }> = [];

  for (let i = 1; i < snapshots.length; i++) {
    const prev = snapshots[i - 1]!;
    const curr = snapshots[i]!;
    if (curr.hourId - prev.hourId !== 3600) continue;

    for (const [itemId, c] of Object.entries(curr.items)) {
      if (anchorSet.has(itemId)) continue;
      const p = prev.items[itemId];
      if (!p) continue;

      if (
        p.priceInExalted !== null &&
        c.priceInExalted !== null &&
        p.volumeInDivine !== null &&
        c.volumeInDivine !== null &&
        p.volumeInExalted !== null &&
        c.volumeInExalted !== null
      ) {
        const errEx = Math.abs(c.priceInExalted / p.priceInExalted - 1) * 100;
        const minDiv = Math.min(p.volumeInDivine, c.volumeInDivine);
        const minEx = Math.min(p.volumeInExalted, c.volumeInExalted);
        const minUnits = Math.min(p.itemVolume, c.itemVolume);
        h2hByDivVolExPrice.push({ x: minDiv, err: errEx });
        h2hByExVolExPrice.push({ x: minEx, err: errEx });
        h2hByUnitsExPrice.push({ x: minUnits, err: errEx });
      }
      if (
        p.priceInDivine !== null &&
        c.priceInDivine !== null &&
        p.volumeInDivine !== null &&
        c.volumeInDivine !== null
      ) {
        const errDiv = Math.abs(c.priceInDivine / p.priceInDivine - 1) * 100;
        const minDiv = Math.min(p.volumeInDivine, c.volumeInDivine);
        h2hByDivVolDivPrice.push({ x: minDiv, err: errDiv });
      }
      if (
        p.sourceAnchor === c.sourceAnchor &&
        p.volumeInDivine !== null &&
        c.volumeInDivine !== null
      ) {
        const errSame = Math.abs(c.priceInSourceAnchor / p.priceInSourceAnchor - 1) * 100;
        const minDiv = Math.min(p.volumeInDivine, c.volumeInDivine);
        h2hByDivVolSameAnchor.push({ x: minDiv, err: errSame });
      }
    }
  }

  const crossByDivVol: Array<{ x: number; err: number }> = [];
  const crossByExVol: Array<{ x: number; err: number }> = [];
  const crossSpreadRatios: number[] = [];

  for (const snap of snapshots) {
    const divInEx = snap.anchors.divineInExalted?.priceInAnchor ?? null;
    const chaosInEx = snap.anchors.chaosInExalted?.priceInAnchor ?? null;

    for (const [itemId, item] of Object.entries(snap.items)) {
      if (anchorSet.has(itemId)) continue;
      if (item.altMarkets.length === 0) continue;

      const allEx: number[] = [];
      if (item.priceInExalted !== null) allEx.push(item.priceInExalted);
      for (const alt of item.altMarkets) {
        const ex = quoteToEx(alt.priceInAnchor, alt.anchorId, divInEx, chaosInEx);
        if (ex !== null && ex > 0) allEx.push(ex);
      }
      if (allEx.length >= 2) {
        crossSpreadRatios.push(Math.max(...allEx) / Math.min(...allEx));
      }

      if (
        item.priceInExalted === null ||
        item.volumeInDivine === null ||
        item.volumeInDivine < refMinVolDiv
      ) {
        continue;
      }

      for (const alt of item.altMarkets) {
        const altEx = quoteToEx(alt.priceInAnchor, alt.anchorId, divInEx, chaosInEx);
        if (altEx === null || alt.volumeInDivine === null || alt.volumeInExalted === null) {
          continue;
        }
        const errPct = Math.abs(altEx / item.priceInExalted - 1) * 100;
        crossByDivVol.push({ x: alt.volumeInDivine, err: errPct });
        crossByExVol.push({ x: alt.volumeInExalted, err: errPct });
      }
    }
  }

  return {
    h2hDivVolExPrice: bucketStats(h2hByDivVolExPrice, DIV_VOL_BUCKETS),
    h2hDivVolDivPrice: bucketStats(h2hByDivVolDivPrice, DIV_VOL_BUCKETS),
    h2hDivVolSameAnchor: bucketStats(h2hByDivVolSameAnchor, DIV_VOL_BUCKETS),
    h2hExVolExPrice: bucketStats(h2hByExVolExPrice, EX_VOL_BUCKETS),
    h2hUnitsExPrice: bucketStats(h2hByUnitsExPrice, UNIT_BUCKETS),
    crossDivVol: bucketStats(crossByDivVol, DIV_VOL_BUCKETS),
    crossExVol: bucketStats(crossByExVol, EX_VOL_BUCKETS),
    crossSpreadSummary: summarize(crossSpreadRatios),
    totalH2hSamples: h2hByDivVolExPrice.length,
    totalCrossSamples: crossByDivVol.length,
  };
}

function printCurve(
  title: string,
  rows: Array<{ label: string; n: number; median: number | null; p75: number | null; p90: number | null }>,
): void {
  console.log(`\n${title}`);
  console.log("  bucket        n      med%    p75%    p90%");
  for (const r of rows) {
    console.log(
      `  ${r.label.padEnd(11)} ${String(r.n).padStart(5)}   ${fmt(r.median, 1).padStart(6)}  ${fmt(r.p75, 1).padStart(6)}  ${fmt(r.p90, 1).padStart(6)}`,
    );
  }
}

function inspectLeagueOverview(
  league: string,
  rawHours: Array<{ hourId: number; data: RawHourResponse }>,
  snapshots: HourLeagueSnapshot[],
  itemsMeta: Record<string, ItemMeta>,
) {
  const marketCounts: number[] = [];
  const zeroCounts: number[] = [];
  const distinctItems = new Set<string>();
  const directItems = new Set<string>();
  const unpricedCounts = new Map<string, number>();
  const nonDirectPairs = new Map<string, Array<{ hourId: number; other: string; volSelf: number; volOther: number }>>();
  const divExSeries: number[] = [];
  const chaosExSeries: number[] = [];
  const divChaosSeries: number[] = [];
  const triGaps: number[] = [];

  for (let i = 0; i < rawHours.length; i++) {
    const { hourId, data } = rawHours[i]!;
    const snap = snapshots[i]!;
    const leagueMarkets = data.markets.filter((m) => m.league === league);
    marketCounts.push(leagueMarkets.length);
    let zero = 0;
    const tradedInHour: RawMarketRecord[] = [];
    for (const m of leagueMarkets) {
      distinctItems.add(m.market_pair[0]);
      distinctItems.add(m.market_pair[1]);
      const va = m.volume_traded[m.market_pair[0]] ?? 0;
      const vb = m.volume_traded[m.market_pair[1]] ?? 0;
      if (va <= 0 || vb <= 0) {
        zero++;
      } else {
        tradedInHour.push(m);
      }
    }
    zeroCounts.push(zero);

    for (const id of Object.keys(snap.items)) {
      directItems.add(id);
    }
    for (const id of snap.unpricedItems) {
      unpricedCounts.set(id, (unpricedCounts.get(id) ?? 0) + 1);
    }
    for (const m of tradedInHour) {
      const [a, b] = m.market_pair;
      if (!snap.items[a] && snap.unpricedItems.includes(a)) {
        const list = nonDirectPairs.get(a) ?? [];
        list.push({ hourId, other: b, volSelf: m.volume_traded[a] ?? 0, volOther: m.volume_traded[b] ?? 0 });
        nonDirectPairs.set(a, list);
      }
      if (!snap.items[b] && snap.unpricedItems.includes(b)) {
        const list = nonDirectPairs.get(b) ?? [];
        list.push({ hourId, other: a, volSelf: m.volume_traded[b] ?? 0, volOther: m.volume_traded[a] ?? 0 });
        nonDirectPairs.set(b, list);
      }
    }

    if (snap.anchors.divineInExalted) divExSeries.push(snap.anchors.divineInExalted.priceInAnchor);
    if (snap.anchors.chaosInExalted) chaosExSeries.push(snap.anchors.chaosInExalted.priceInAnchor);
    if (snap.anchors.divineInChaos) divChaosSeries.push(snap.anchors.divineInChaos.priceInAnchor);
    if (snap.anchors.triangleGapPct !== null) triGaps.push(snap.anchors.triangleGapPct);
  }

  const unknownIds = [...distinctItems].filter((id) => !itemsMeta[id]).sort();
  const alwaysUnpriced = [...unpricedCounts.entries()]
    .filter(([id]) => !directItems.has(id))
    .sort((a, b) => b[1] - a[1]);

  console.log(`\n=== League: ${league} ===`);
  console.log(
    `Markets/hr: min=${Math.min(...marketCounts)}, med=${fmt(quantile([...marketCounts].sort((a, b) => a - b), 0.5), 0)}, max=${Math.max(...marketCounts)}`,
  );
  console.log(
    `Zero-trade markets/hr: min=${Math.min(...zeroCounts)}, med=${fmt(quantile([...zeroCounts].sort((a, b) => a - b), 0.5), 0)}, max=${Math.max(...zeroCounts)}`,
  );
  console.log(
    `Distinct items: ${distinctItems.size}, ever directly priced: ${directItems.size}, never directly priced (traded only non-anchor): ${alwaysUnpriced.length}, unknown IDs: ${unknownIds.length}`,
  );
  if (unknownIds.length > 0) console.log("Unknown IDs:", unknownIds);

  const divExS = summarize(divExSeries);
  const chaosExS = summarize(chaosExSeries);
  const divChaosS = summarize(divChaosSeries);
  const triS = summarize(triGaps);
  console.log(
    `Divine/Exalted: n=${divExS.n}, min=${fmt(Math.min(...divExSeries), 2)}, med=${fmt(divExS.median, 2)}, max=${fmt(Math.max(...divExSeries), 2)}`,
  );
  console.log(
    `Chaos/Exalted:  n=${chaosExS.n}, min=${fmt(Math.min(...chaosExSeries), 2)}, med=${fmt(chaosExS.median, 2)}, max=${fmt(Math.max(...chaosExSeries), 2)}`,
  );
  console.log(
    `Divine/Chaos:   n=${divChaosS.n}, min=${fmt(Math.min(...divChaosSeries), 2)}, med=${fmt(divChaosS.median, 2)}, max=${fmt(Math.max(...divChaosSeries), 2)}`,
  );
  console.log(
    `Triangle gap %: n=${triS.n}, min=${fmt(Math.min(...triGaps), 2)}%, med=${fmt(triS.median, 2)}%, max=${fmt(Math.max(...triGaps), 2)}%`,
  );

  // Inspect latest hour non-direct items & sample of always-unpriced items.
  const latestSnap = snapshots[snapshots.length - 1]!;
  console.log(
    `Latest hour (${hourLabel(latestSnap.hourId)}Z): priced=${Object.keys(latestSnap.items).length}, unpricedTraded=${latestSnap.unpricedItems.length}`,
  );
  if (alwaysUnpriced.length > 0) {
    console.log("  Sample never-directly-priced items:");
    for (const [id, hrs] of alwaysUnpriced.slice(0, 10)) {
      const pairs = nonDirectPairs.get(id) ?? [];
      const partners = [...new Set(pairs.map((p) => itemsMeta[p.other]?.name ?? p.other))];
      const totalUnits = pairs.reduce((s, p) => s + p.volSelf, 0);
      console.log(
        `    ${itemsMeta[id]?.name ?? id}: tradedHrs=${hrs}, totalUnits=${totalUnits}, partners=[${partners.slice(0, 4).join(", ")}]`,
      );
    }
  }

  return {
    marketsMin: Math.min(...marketCounts),
    marketsMax: Math.max(...marketCounts),
    zeroMin: Math.min(...zeroCounts),
    zeroMax: Math.max(...zeroCounts),
    distinctItems: distinctItems.size,
    directItems: directItems.size,
    neverDirectCount: alwaysUnpriced.length,
    neverDirectSample: alwaysUnpriced.slice(0, 10).map(([id, hrs]) => ({
      id,
      name: itemsMeta[id]?.name ?? id,
      hrs,
      totalUnits: (nonDirectPairs.get(id) ?? []).reduce((s, p) => s + p.volSelf, 0),
    })),
    unknownIds,
    triangleGapMin: triGaps.length ? Math.min(...triGaps) : null,
    triangleGapMed: triS.median,
    triangleGapMax: triGaps.length ? Math.max(...triGaps) : null,
  };
}

function buildActiveIdByName(
  itemsMeta: Record<string, ItemMeta>,
  snapshots: HourLeagueSnapshot[],
): Map<string, string> {
  const activeIds = new Set<string>();
  for (const s of snapshots) {
    for (const id of Object.keys(s.items)) activeIds.add(id);
  }
  const byName = new Map<string, string[]>();
  for (const [id, meta] of Object.entries(itemsMeta)) {
    const list = byName.get(meta.name) ?? [];
    list.push(id);
    byName.set(meta.name, list);
  }
  const resolved = new Map<string, string>();
  for (const [name, ids] of byName) {
    const active = ids.find((id) => activeIds.has(id));
    resolved.set(name, active ?? ids[0]!);
  }
  return resolved;
}

function evaluateTenItems(
  snapshots: HourLeagueSnapshot[],
  byName: Map<string, string>,
  thresholds: TrustThresholds,
  names: string[],
) {
  const results = [];
  for (const name of names) {
    const id = byName.get(name);
    if (!id) continue;
    let solid = 0;
    let thin = 0;
    let noTrade = 0;
    const volsDiv: number[] = [];
    const volsEx: number[] = [];
    const units: number[] = [];
    const jumps: number[] = [];
    let prevPrice: number | null = null;
    let prevHour = -1;

    for (const snap of snapshots) {
      const item = snap.items[id];
      if (!item) {
        noTrade++;
        prevPrice = null;
        continue;
      }
      const volDiv = item.volumeInDivine;
      const volEx = item.volumeInExalted;
      if (volDiv !== null) volsDiv.push(volDiv);
      if (volEx !== null) volsEx.push(volEx);
      units.push(item.itemVolume);

      const isSolid =
        (thresholds.solidMinVolDiv === undefined ||
          (volDiv !== null && volDiv >= thresholds.solidMinVolDiv)) &&
        (thresholds.solidMinVolEx === undefined ||
          (volEx !== null && volEx >= thresholds.solidMinVolEx)) &&
        (thresholds.solidMinUnits === undefined ||
          item.itemVolume >= thresholds.solidMinUnits);

      if (isSolid) solid++;
      else thin++;

      if (prevPrice !== null && snap.hourId - prevHour === 3600 && item.priceInExalted !== null) {
        jumps.push(Math.abs(item.priceInExalted / prevPrice - 1) * 100);
      }
      prevPrice = item.priceInExalted;
      prevHour = snap.hourId;
    }

    const vDivS = summarize(volsDiv);
    const vExS = summarize(volsEx);
    const uS = summarize(units);
    const jS = summarize(jumps);
    results.push({
      name,
      id,
      solid,
      thin,
      noTrade,
      medVolDiv: vDivS.median,
      medVolEx: vExS.median,
      medUnits: uS.median,
      medJumpPct: jS.median,
      p90JumpPct: jS.p90,
    });
  }
  return results;
}

async function main(): Promise<void> {
  const meta = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as Phase1Meta;
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;

  const hourIds: number[] = [];
  for (let h = meta.startHour48; h <= meta.latestHour; h += 3600) {
    hourIds.push(h);
  }
  const rawHours = await Promise.all(
    hourIds.map(async (hourId) => ({ hourId, data: await loadHour(hourId) })),
  );

  // Verify next_change_id chain continuity.
  let chainBreaks = 0;
  for (let i = 0; i < rawHours.length - 1; i++) {
    const curr = rawHours[i]!;
    const next = rawHours[i + 1]!;
    if (Number(curr.data.next_change_id) !== next.hourId) {
      chainBreaks++;
      console.error(`Chain break: ${curr.hourId} -> next_change_id=${curr.data.next_change_id}, expected ${next.hourId}`);
    }
  }
  console.log(
    `Loaded ${rawHours.length} hours (${meta.startHour48Utc} to ${meta.latestHourUtc}). Chain breaks: ${chainBreaks}`,
  );

  // Verify boundary hours around league starts.
  for (const ls of meta.leagueStarts) {
    if (ls.firstMarketHour !== null) {
      const prevPath = path.join(RAW_GGG_DIR, `${ls.firstMarketHour - 3600}.json`);
      const firstPath = path.join(RAW_GGG_DIR, `${ls.firstMarketHour}.json`);
      const prevCount = existsSync(prevPath)
        ? (JSON.parse(await readFile(prevPath, "utf8")) as RawHourResponse).markets.filter(
            (m) => m.league === ls.league,
          ).length
        : -1;
      const firstCount = existsSync(firstPath)
        ? (JSON.parse(await readFile(firstPath, "utf8")) as RawHourResponse).markets.filter(
            (m) => m.league === ls.league,
          ).length
        : -1;
      console.log(
        `Boundary check "${ls.league}": prev(${hourLabel(ls.firstMarketHour - 3600)}Z)=${prevCount} markets, first(${hourLabel(ls.firstMarketHour)}Z)=${firstCount} markets, firstTraded=${ls.firstTradedHourUtc}`,
      );
    }
  }

  const scLeague = LEAGUES[0];
  const hcLeague = LEAGUES[1];

  const scSnaps = rawHours.map(({ hourId, data }) =>
    computeLeagueHour(hourId, scLeague, data.markets, getTrustThresholds(scLeague)),
  );
  const hcSnaps = rawHours.map(({ hourId, data }) =>
    computeLeagueHour(hourId, hcLeague, data.markets, getTrustThresholds(hcLeague)),
  );
  const byName = buildActiveIdByName(itemsMeta, scSnaps);
  const hcByName = buildActiveIdByName(itemsMeta, hcSnaps);

  const scOverview = inspectLeagueOverview(scLeague, rawHours, scSnaps, itemsMeta);
  const hcOverview = inspectLeagueOverview(hcLeague, rawHours, hcSnaps, itemsMeta);

  // Compute empirical reliability curves for both SC and HC.
  // Use refMinVolDiv = 5 in SC and 1 in HC first, AND also check common 1000 Ex / 1 Div ref.
  const scCurves = analyzeLeagueCurves(scSnaps, 5);
  const hcCurves = analyzeLeagueCurves(hcSnaps, 1);

  console.log(`\n=== SC Reliability Curves (${scLeague}, h2h n=${scCurves.totalH2hSamples}, cross n=${scCurves.totalCrossSamples}) ===`);
  console.log(
    `Multi-market max/min ratio (all direct pairs): n=${scCurves.crossSpreadSummary.n}, med=${fmt(scCurves.crossSpreadSummary.median, 2)}x, p90=${fmt(scCurves.crossSpreadSummary.p90, 2)}x`,
  );
  printCurve("SC Curve A1: h2h jump (Ex price) vs min(vol in Divine)", scCurves.h2hDivVolExPrice);
  printCurve("SC Curve A2: h2h jump (Div price) vs min(vol in Divine)", scCurves.h2hDivVolDivPrice);
  printCurve("SC Curve A3: h2h jump (same anchor) vs min(vol in Divine)", scCurves.h2hDivVolSameAnchor);
  printCurve("SC Curve A4: h2h jump (Ex price) vs min(vol in Exalted)", scCurves.h2hExVolExPrice);
  printCurve("SC Curve A5: h2h jump (Ex price) vs min(item units)", scCurves.h2hUnitsExPrice);
  printCurve("SC Curve B1: cross-market err (M1>=5 Div) vs M2 vol (Divine)", scCurves.crossDivVol);
  printCurve("SC Curve B2: cross-market err (M1>=5 Div) vs M2 vol (Exalted)", scCurves.crossExVol);

  console.log(`\n=== HC Reliability Curves (${hcLeague}, h2h n=${hcCurves.totalH2hSamples}, cross n=${hcCurves.totalCrossSamples}) ===`);
  console.log(
    `Multi-market max/min ratio (all direct pairs): n=${hcCurves.crossSpreadSummary.n}, med=${fmt(hcCurves.crossSpreadSummary.median, 2)}x, p90=${fmt(hcCurves.crossSpreadSummary.p90, 2)}x`,
  );
  printCurve("HC Curve A1: h2h jump (Ex price) vs min(vol in Divine)", hcCurves.h2hDivVolExPrice);
  printCurve("HC Curve A2: h2h jump (Div price) vs min(vol in Divine)", hcCurves.h2hDivVolDivPrice);
  printCurve("HC Curve A3: h2h jump (same anchor) vs min(vol in Divine)", hcCurves.h2hDivVolSameAnchor);
  printCurve("HC Curve A4: h2h jump (Ex price) vs min(vol in Exalted)", hcCurves.h2hExVolExPrice);
  printCurve("HC Curve A5: h2h jump (Ex price) vs min(item units)", hcCurves.h2hUnitsExPrice);
  printCurve("HC Curve B1: cross-market err (M1>=1 Div) vs M2 vol (Divine)", hcCurves.crossDivVol);
  printCurve("HC Curve B2: cross-market err (M1>=1 Div) vs M2 vol (Exalted)", hcCurves.crossExVol);

  // Pick 10 orbs for preview (provisional thresholds checked before updating pricing.ts).
  const candidateNames = [
    "Mirror of Kalandra",
    "Hinekora's Lock",
    "Fracturing Orb",
    "Perfect Chaos Orb",
    "Perfect Exalted Orb",
    "Orb of Annulment",
    "Perfect Jeweller's Orb",
    "Orb of Chance",
    "Vaal Orb",
    "Orb of Alchemy",
    "Regal Orb",
    "Artificer's Orb",
    "Gemcutter's Prism",
    "Lesser Jeweller's Orb",
    "Chance Shard",
  ];
  const availableNames = candidateNames.filter((n) => {
    const id = byName.get(n);
    return id !== undefined && scSnaps.some((s) => s.items[id] !== undefined);
  });
  console.log("\nAvailable candidate orbs in SC 48h:", availableNames.join(", "));

  const scTh = getTrustThresholds(scLeague);
  const hcTh = getTrustThresholds(hcLeague);
  const sc10Preview = evaluateTenItems(scSnaps, byName, scTh, availableNames);
  console.log(`\n=== Candidate orb liquidity summary (SC, >=${scTh.solidMinVolDiv} Div) ===`);
  for (const r of sc10Preview) {
    console.log(
      `  ${r.name.padEnd(26)} solid=${String(r.solid).padStart(2)} thin=${String(r.thin).padStart(2)} gap=${String(r.noTrade).padStart(2)} medVolDiv=${fmt(r.medVolDiv, 1).padStart(7)} medVolEx=${fmt(r.medVolEx, 0).padStart(7)} medUnits=${fmt(r.medUnits, 0).padStart(6)} medJump=${fmt(r.medJumpPct, 1)}% p90Jump=${fmt(r.p90JumpPct, 1)}%`,
    );
  }

  const hc10Preview = evaluateTenItems(hcSnaps, hcByName, hcTh, availableNames);
  console.log(`\n=== Candidate orb liquidity summary (HC, >=${hcTh.solidMinVolDiv} Div) ===`);
  for (const r of hc10Preview) {
    console.log(
      `  ${r.name.padEnd(26)} solid=${String(r.solid).padStart(2)} thin=${String(r.thin).padStart(2)} gap=${String(r.noTrade).padStart(2)} medVolDiv=${fmt(r.medVolDiv, 1).padStart(7)} medVolEx=${fmt(r.medVolEx, 0).padStart(7)} medUnits=${fmt(r.medUnits, 0).padStart(6)} medJump=${fmt(r.medJumpPct, 1)}% p90Jump=${fmt(r.p90JumpPct, 1)}%`,
    );
  }

  // Compare newest SC hour against poe.ninja.
  const pnPath = path.join(RAW_POENINJA_DIR, "currency_sc.json");
  const pnMetaPath = path.join(RAW_POENINJA_DIR, "currency_sc.meta.json");
  const pn = JSON.parse(await readFile(pnPath, "utf8")) as PoeNinjaOverview;
  const pnMeta = JSON.parse(await readFile(pnMetaPath, "utf8")) as SavedHttpMeta;

  const pnFetchedMs = Date.parse(pnMeta.fetchedAtUtc);
  const pnAgeSec = Number(pnMeta.headers.age ?? "0");
  const pnApproxBuiltUtc = new Date(pnFetchedMs - pnAgeSec * 1000).toISOString();

  const latestSc = scSnaps[scSnaps.length - 1]!;
  console.log(`\n=== poe.ninja comparison vs SC ${hourLabel(latestSc.hourId)}Z ===`);
  console.log(
    `poe.ninja fetchedAt=${pnMeta.fetchedAtUtc}, date=${pnMeta.headers.date}, age=${pnMeta.headers.age}s, approxBuilt=${pnApproxBuiltUtc}, etag=${pnMeta.headers.etag}`,
  );
  console.log(`poe.ninja core.rates=${JSON.stringify(pn.core.rates)}`);
  console.log(
    `Our latest anchors: divInEx=${fmt(latestSc.anchors.divineInExalted?.priceInAnchor, 2)}, divInChaos=${fmt(latestSc.anchors.divineInChaos?.priceInAnchor, 2)}, chaosInEx=${fmt(latestSc.anchors.chaosInExalted?.priceInAnchor, 2)}, triangleGap=${fmt(latestSc.anchors.triangleGapPct, 2)}%`,
  );

  // Compare Div/Chaos 24h volume against poe.ninja volumePrimaryValue.
  const last24Sc = scSnaps.slice(-24);
  const divChaosVol24 = last24Sc.reduce(
    (sum, s) => sum + (s.anchors.divineInChaos?.itemVolume ?? 0),
    0,
  );
  const divExVol24 = last24Sc.reduce(
    (sum, s) => sum + (s.anchors.divineInExalted?.itemVolume ?? 0),
    0,
  );
  const chaosExVol24 = last24Sc.reduce(
    (sum, s) => sum + (s.anchors.chaosInExalted?.itemVolume ?? 0),
    0,
  );
  const last48DivChaosVol = scSnaps.reduce(
    (sum, s) => sum + (s.anchors.divineInChaos?.itemVolume ?? 0),
    0,
  );
  console.log(
    `Our Div/Chaos volume: 1h=${latestSc.anchors.divineInChaos?.itemVolume ?? 0}, 24h=${divChaosVol24}, 48h=${last48DivChaosVol} (Div/Ex 24h=${divExVol24}, Chaos/Ex 24h=${chaosExVol24} chaos)`,
  );

  const pnItemById = new Map<string, PoeNinjaItem>();
  for (const it of pn.items) pnItemById.set(it.id, it);

  const ourIdByName = byName;

  const pnComparisons = [];
  const unmatchedPn: string[] = [];

  for (const line of pn.lines) {
    const pnIt = pnItemById.get(line.id);
    if (!pnIt) {
      unmatchedPn.push(line.id);
      continue;
    }
    const ourId = ourIdByName.get(pnIt.name);
    if (!ourId) {
      unmatchedPn.push(`${line.id} (${pnIt.name})`);
      continue;
    }
    const latestItem = latestSc.items[ourId];
    const oursDiv = latestItem?.priceInDivine ?? null;
    const diffPct = oursDiv !== null ? (oursDiv / line.primaryValue - 1) * 100 : null;

    // Check previous 6 hours + 24h VWAP/mean to diagnose >5% differences.
    const recent: Array<{ offset: number; div: number | null; volDiv: number | null }> = [];
    for (let off = 0; off <= 5; off++) {
      const snap = scSnaps[scSnaps.length - 1 - off];
      const it = snap?.items[ourId];
      recent.push({
        offset: off,
        div: it?.priceInDivine ?? null,
        volDiv: it?.volumeInDivine ?? null,
      });
    }
    // Check 24h volume-weighted average (in Divine)
    let wSum = 0;
    let wDen = 0;
    let last24VolDiv = 0;
    for (const s of last24Sc) {
      const it = s.items[ourId];
      if (!it || it.priceInDivine === null || it.volumeInDivine === null) continue;
      last24VolDiv += it.volumeInDivine;
      wSum += it.priceInDivine * it.itemVolume;
      wDen += it.itemVolume;
    }
    const vwap24Div = wDen > 0 ? wSum / wDen : null;

    // Check our last 10 hours / 12 hours VWAP / simple avg too
    let bestOffset = 0;
    let bestOffsetDiff = diffPct !== null ? Math.abs(diffPct) : Infinity;
    for (const r of recent) {
      if (r.div === null) continue;
      const d = Math.abs((r.div / line.primaryValue - 1) * 100);
      if (d < bestOffsetDiff) {
        bestOffsetDiff = d;
        bestOffset = r.offset;
      }
    }

    // Check raw anchor quote matching poe.ninja maxVolumeCurrency
    let pnAnchorDiffPct: number | null = null;
    if (latestItem && line.maxVolumeCurrency === "exalted" && latestItem.priceInExalted !== null && pn.core.rates["exalted"]) {
      const pnEx = line.primaryValue * pn.core.rates["exalted"];
      pnAnchorDiffPct = (latestItem.priceInExalted / pnEx - 1) * 100;
    }

    pnComparisons.push({
      id: line.id,
      name: pnIt.name,
      ourId,
      pnDiv: line.primaryValue,
      oursDiv,
      diffPct,
      pnVolDiv: line.volumePrimaryValue,
      our24hVolDiv: last24VolDiv,
      our1hVolDiv: latestItem?.volumeInDivine ?? 0,
      our1hVolEx: latestItem?.volumeInExalted ?? 0,
      our1hUnits: latestItem?.itemVolume ?? 0,
      ourAnchor: latestItem ? anchorShort(latestItem.sourceAnchor) : null,
      pnAnchor: line.maxVolumeCurrency,
      bestOffset,
      bestOffsetDiffPct: Number.isFinite(bestOffsetDiff) ? bestOffsetDiff : null,
      vwap24Div,
      vwap24DiffPct: vwap24Div !== null ? (vwap24Div / line.primaryValue - 1) * 100 : null,
      pnAnchorDiffPct,
      altMarketsCount: latestItem?.altMarkets.length ?? 0,
    });
  }

  pnComparisons.sort((a, b) => Math.abs(b.diffPct ?? -1) - Math.abs(a.diffPct ?? -1));
  console.log(
    `Matched ${pnComparisons.length}/${pn.lines.length} poe.ninja Currency lines (unmatched=${unmatchedPn.length})`,
  );
  if (unmatchedPn.length > 0) console.log("Unmatched:", unmatchedPn);

  const within5 = pnComparisons.filter((c) => c.diffPct !== null && Math.abs(c.diffPct) <= 5);
  const over5 = pnComparisons.filter((c) => c.diffPct !== null && Math.abs(c.diffPct) > 5);
  const missing = pnComparisons.filter((c) => c.diffPct === null);
  console.log(`Within 5%: ${within5.length}, >5%: ${over5.length}, missing in latest hour: ${missing.length}`);

  console.log("\nAll poe.ninja comparisons (sorted by |diff%|):");
  console.log("  name                          pnDiv       oursDiv     diff%   1hVolD  24hVolD  ourA  pnA  bestLag  vwap24Diff%");
  for (const c of pnComparisons) {
    console.log(
      `  ${c.name.padEnd(28)} ${fmt(c.pnDiv, 6).padStart(10)}  ${fmt(c.oursDiv, 6).padStart(10)}  ${fmt(c.diffPct, 1).padStart(6)}  ${fmt(c.our1hVolDiv, 1).padStart(7)}  ${fmt(c.our24hVolDiv, 0).padStart(7)}  ${(c.ourAnchor ?? "-").padEnd(5)} ${c.pnAnchor.slice(0, 5).padEnd(5)}  -${c.bestOffset}h(${fmt(c.bestOffsetDiffPct, 1)}%)  ${fmt(c.vwap24DiffPct, 1)}%`,
    );
  }

  // Also dump exact 48h series for key 10 orbs + Divine (Ex & Chaos) + Chaos (Ex).
  const tableNames = [
    "Mirror of Kalandra",
    "Hinekora's Lock",
    "Fracturing Orb",
    "Perfect Chaos Orb",
    "Perfect Exalted Orb",
    "Orb of Annulment",
    "Perfect Jeweller's Orb",
    "Orb of Chance",
    "Vaal Orb",
    "Orb of Alchemy",
  ];
  const tableIds = tableNames.map((n) => ({ name: n, id: byName.get(n)! }));
  const hourlyTable = scSnaps.map((s) => {
    const row: Record<string, number | string | null> = {
      hourId: s.hourId,
      hourUtc: hourLabel(s.hourId),
      divInEx: s.anchors.divineInExalted?.priceInAnchor ?? null,
      divInChaos: s.anchors.divineInChaos?.priceInAnchor ?? null,
      chaosInEx: s.anchors.chaosInExalted?.priceInAnchor ?? null,
      triGapPct: s.anchors.triangleGapPct,
    };
    for (const { name, id } of tableIds) {
      row[name] = s.items[id]?.priceInExalted ?? null;
      row[`${name}__volDiv`] = s.items[id]?.volumeInDivine ?? null;
    }
    return row;
  });

  // Save full structured JSON for report generation.
  await writeFile(
    "data/raw/phase1-analysis.json",
    JSON.stringify(
      {
        meta,
        chainBreaks,
        scOverview,
        hcOverview,
        scCurves,
        hcCurves,
        sc10Preview,
        hc10Preview,
        pnMeta,
        pnApproxBuiltUtc,
        pnCoreRates: pn.core.rates,
        pnComparisons,
        hourlyTable,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log("\nSaved data/raw/phase1-analysis.json");
}

await main();
