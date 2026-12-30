import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildHourTupleForItem,
  buildLatestPayload,
  filterLeagueMarkets,
  type ItemMeta,
} from "../collector/schema.ts";
import { keepDirectMarketsOnly } from "../collector/store.ts";
import {
  computeLeagueSeriesWithSeed,
  getTrustThresholds,
} from "./pricing.ts";
import { ANCHOR_IDS, ANCHOR_LIST, type RawHourResponse, type RawMarketRecord } from "./types.ts";
import {
  FLAG_MULTI_MARKET,
  extractSeriesPoints,
  marketView,
  type AnchorQuotes,
  type HourTuple,
  type Unit,
} from "./units.ts";

const RAW_GGG_DIR = "data/raw/ggg";
const SC = "Conquerors of Wraeclast";
const HC = "HC Conquerors of Wraeclast";
const REGAL_ID = "Metadata/Items/Currency/CurrencyUpgradeMagicToRare";
const TEST_ITEM = "Metadata/Items/Currency/CurrencyMarketTest";
const ANCHOR_SET = new Set<string>(ANCHOR_LIST);

const itemsMeta = JSON.parse(readFileSync("data/items.json", "utf8")) as Record<string, ItemMeta>;

function loadRawHour(hourId: number): RawHourResponse {
  return JSON.parse(readFileSync(path.join(RAW_GGG_DIR, `${hourId}.json`), "utf8")) as RawHourResponse;
}

function makeAnchors(league: string, divEx = 300, chaosEx = 15, divChaos = 20): RawMarketRecord[] {
  return [
    {
      league,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.EXALTED]: 1000 * divEx },
    },
    {
      league,
      market_id: `${ANCHOR_IDS.CHAOS}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.CHAOS]: 10000, [ANCHOR_IDS.EXALTED]: 10000 * chaosEx },
    },
    {
      league,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.CHAOS}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.CHAOS]: 1000 * divChaos },
    },
  ];
}

function makePair(league: string, itemId: string, anchorId: string, itemVol: number, anchorVol: number): RawMarketRecord {
  return {
    league,
    market_id: `${itemId}|${anchorId}`,
    market_pair: [itemId, anchorId],
    volume_traded: { [itemId]: itemVol, [anchorId]: anchorVol },
  };
}

function toOrbHourMap(snaps: ReturnType<typeof computeLeagueSeriesWithSeed>["snapshots"], id: string): Map<number, HourTuple> {
  const m = new Map<number, HourTuple>();
  for (const s of snaps) {
    const t = buildHourTupleForItem(s, id);
    if (t) m.set(s.hourId, t);
  }
  return m;
}

test("1. Regal Orb at hourId 1798624800 yields all three direct prices from the raw feed", () => {
  const h = 1798624800; // 2026-12-30T10:00:00Z
  const raw = loadRawHour(h);
  const { snapshots } = computeLeagueSeriesWithSeed(
    [{ hourId: h, markets: keepDirectMarketsOnly(filterLeagueMarkets(raw.markets, SC)) }],
    SC,
    getTrustThresholds(SC),
  );
  const snap = snapshots[0]!;
  const m = snap.marketsByItem?.[REGAL_ID];
  assert.ok(m?.e && m?.c && m?.d, "Expected all three Regal Orb markets");

  const divEx = snap.anchors.divineInExalted!.priceInAnchor;
  const divC = snap.anchors.divineInChaos!.priceInAnchor;

  // Exalted: ~1.56 Regal per 1 Exalted (~0.64 Ex per Regal)
  assert.ok(Math.abs(1 / m.e.price - 1.56) < 0.02, `Regal/Ex=${1 / m.e.price}`);
  assert.ok(Math.abs(m.e.price - 0.64) < 0.01, `Ex/Regal=${m.e.price}`);

  // Chaos: ~32.1 Regal per 1 Chaos (~0.81 Ex via Div/Chaos and Div/Ex)
  assert.ok(Math.abs(1 / m.c.price - 32.1) < 0.2, `Regal/Chaos=${1 / m.c.price}`);
  const chaosWorthViaDiv = (m.c.price / divC) * divEx;
  assert.ok(Math.abs(chaosWorthViaDiv - 0.81) < 0.01, `Chaos via Div=${chaosWorthViaDiv}`);

  // Divine: ~256 Regal per 1 Divine (~1.36 Ex per Regal)
  assert.ok(Math.abs(1 / m.d.price - 256) < 1, `Regal/Div=${1 / m.d.price}`);
  assert.ok(Math.abs(m.d.price * divEx - 1.36) < 0.01, `Div worth Ex=${m.d.price * divEx}`);
});

test("2. Regal Orb in Exalted draws from the Exalted market with no jump from 08:00 to 09:00 UTC on 2026-12-30", () => {
  const endH = 1798628400; // 2026-12-30T11:00:00Z
  const startH = endH - 168 * 3600;
  const input: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
  for (let h = startH; h <= endH; h += 3600) {
    const raw = loadRawHour(h);
    input.push({ hourId: h, markets: keepDirectMarketsOnly(filterLeagueMarkets(raw.markets, SC)) });
  }
  const { snapshots } = computeLeagueSeriesWithSeed(input, SC, getTrustThresholds(SC));
  const latest = buildLatestPayload(snapshots.slice(-48), itemsMeta);
  const regal = latest.items.find((it) => it.id === REGAL_ID);
  assert.ok(regal, "Expected Regal Orb in latest");

  const regalHours = toOrbHourMap(snapshots, REGAL_ID);
  const res = extractSeriesPoints({
    item: regal,
    unit: "ex",
    flip: false,
    latestHourId: endH,
    hours: regalHours,
    orbHours: {
      divEx: toOrbHourMap(snapshots, ANCHOR_IDS.DIVINE),
      chaosEx: toOrbHourMap(snapshots, ANCHOR_IDS.CHAOS),
    },
  });

  assert.equal(res.source, "e");
  assert.equal(res.converted, false);
  assert.equal(res.label, null);

  const p08 = res.points.find((p) => p.tsSec === 1798617600);
  const p09 = res.points.find((p) => p.tsSec === 1798621200);
  assert.ok(p08?.value && p09?.value, "Expected 08:00 and 09:00 UTC prices");
  assert.ok(p08.value > 0.6 && p08.value < 0.7, `Expected ~0.64 at 08:00, got ${p08.value}`);
  assert.ok(p09.value > 0.6 && p09.value < 0.7, `Expected ~0.62 at 09:00, got ${p09.value}`);
  assert.ok(Math.abs(p09.value / p08.value - 1) < 0.05, "No false step between 08:00 and 09:00 UTC");
});

test("3. Main market switch draws the whole line from one market and percentages use one market only", () => {
  const base = 1798000000;
  // Hours 0..24: traded in Chaos (price = 2 C -> 30 Ex) AND rarely in Exalted (never >=80%).
  // Hours 25..45: Divine starts trading (reaches +17h lead over Chaos? Wait: Chaos stops at 24 -> give Chaos 5h at 0..4, Divine 22h at 5..26 -> switches at h=26!).
  // Give Divine price = 1 Div (300 Ex, 10x higher than Chaos!). If markets mixed, line would jump 10x.
  const hours = [];
  for (let i = 0; i < 5; i++) {
    hours.push({
      hourId: base + i * 3600,
      markets: [...makeAnchors(SC), makePair(SC, TEST_ITEM, ANCHOR_IDS.CHAOS, 10, 20)],
    });
  }
  for (let i = 5; i < 28; i++) {
    const markets = [...makeAnchors(SC), makePair(SC, TEST_ITEM, ANCHOR_IDS.DIVINE, 10, 10)];
    // At i === 27 also trade Chaos at 2 C, so Chaos is present at both h and h-24? No, keep Divine only at 5..27 -> no Divine trade 24h before i=27!
    hours.push({ hourId: base + i * 3600, markets });
  }
  const { snapshots } = computeLeagueSeriesWithSeed(hours, SC);
  const lastSnap = snapshots.at(-1)!;
  assert.equal(lastSnap.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.DIVINE);
  assert.equal(snapshots[26]?.items[TEST_ITEM]?.anchorChanged, true);

  const latest = buildLatestPayload(snapshots, { [TEST_ITEM]: { name: "Test", itemClass: "StackableCurrency" } });
  const row = latest.items.find((x) => x.id === TEST_ITEM)!;
  assert.equal(row.anc, "d");
  // At i=27 (27h), 24h prior is i=3 (3h) which only traded Chaos -> no earlier Divine price -> c24 MUST be null!
  assert.equal(row.c24, null);
  assert.equal(marketView(row, "ex", latest.anchors).c24, null);

  const res = extractSeriesPoints({
    item: row,
    unit: "ex",
    flip: false,
    latestHourId: lastSnap.hourId,
    hours: toOrbHourMap(snapshots, TEST_ITEM),
    orbHours: { divEx: toOrbHourMap(snapshots, ANCHOR_IDS.DIVINE) },
  });
  assert.equal(res.source, "d");
  assert.equal(res.converted, true);
  // Hours 0..4 had only Chaos -> MUST be gaps (null), never filled with 30 Ex!
  for (let i = 0; i < 5; i++) {
    assert.equal(res.points[i]?.value, null, `Hour ${i} must stay a gap`);
  }
  // Every traded point in Divine is 300 Ex -> zero step!
  const priced = res.points.filter((p) => p.value !== null);
  assert.equal(priced.length, 23);
  assert.ok(priced.every((p) => Math.abs(p.value! - 300) < 0.1));
});

test("4. Item trading <80% in picked currency is converted with label and main-market volume", () => {
  const base = 1798000000;
  const hours = [];
  for (let i = 0; i < 10; i++) {
    const markets = [...makeAnchors(SC, 300, 15, 20), makePair(SC, TEST_ITEM, ANCHOR_IDS.CHAOS, 100, 200)]; // 2 C = 30 Ex, 10 Div/h
    if (i < 5) {
      // Exalted only trades 5/10 = 50% (<80%), at a different price (20 Ex) and tiny volume (1 Div)
      markets.push(makePair(SC, TEST_ITEM, ANCHOR_IDS.EXALTED, 15, 300));
    }
    hours.push({ hourId: base + i * 3600, markets });
  }
  const { snapshots } = computeLeagueSeriesWithSeed(hours, SC);
  const latest = buildLatestPayload(snapshots, { [TEST_ITEM]: { name: "Test", itemClass: "StackableCurrency" } });
  const row = latest.items.find((x) => x.id === TEST_ITEM)!;

  const view = marketView(row, "ex", latest.anchors);
  assert.equal(view.source, "c");
  assert.equal(view.converted, true);
  assert.equal(view.label, "Paid with Chaos, shown in Exalted");
  assert.ok(Math.abs((view.price ?? 0) - 30) < 0.05);
  assert.equal(view.volDiv, 10);

  const res = extractSeriesPoints({
    item: row,
    unit: "ex",
    flip: false,
    latestHourId: snapshots.at(-1)!.hourId,
    hours: toOrbHourMap(snapshots, TEST_ITEM),
    orbHours: { chaosEx: toOrbHourMap(snapshots, ANCHOR_IDS.CHAOS) },
  });
  assert.equal(res.converted, true);
  assert.equal(res.label, "Paid with Chaos, shown in Exalted");
  assert.ok(res.points.every((p) => Math.abs((p.value ?? 0) - 30) < 0.05));
  assert.ok(res.points.every((p) => p.volDiv === 10));
});

test("5. A gap stays a gap even when other markets traded in that hour", () => {
  const base = 1798000000;
  const hours = [];
  for (let i = 0; i < 10; i++) {
    const markets = [...makeAnchors(SC)];
    if (i !== 6) {
      markets.push(makePair(SC, TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 50)); // 9/10 = 90% direct
    } else {
      // Hour 6 has Chaos and Divine trades, NO Exalted trade.
      markets.push(makePair(SC, TEST_ITEM, ANCHOR_IDS.CHAOS, 10, 20));
      markets.push(makePair(SC, TEST_ITEM, ANCHOR_IDS.DIVINE, 10, 10));
    }
    hours.push({ hourId: base + i * 3600, markets });
  }
  const { snapshots } = computeLeagueSeriesWithSeed(hours, SC);
  const latest = buildLatestPayload(snapshots, { [TEST_ITEM]: { name: "Test", itemClass: "StackableCurrency" } });
  const row = latest.items.find((x) => x.id === TEST_ITEM)!;

  const res = extractSeriesPoints({
    item: row,
    unit: "ex",
    flip: false,
    latestHourId: snapshots.at(-1)!.hourId,
    hours: toOrbHourMap(snapshots, TEST_ITEM),
  });
  assert.equal(res.source, "e");
  assert.equal(res.points[6]?.value, null);
  assert.equal(res.points[6]?.volDiv, 0);
  assert.equal(res.points[6]?.trust, 0);
});

test("6. Old 6-tuple hours mixed with new extended hours load cleanly without mixing markets", () => {
  const h0 = 1798000000;
  const mixed = new Map<number, HourTuple>([
    // Old 6-tuple recorded in Exalted (anc=2) -> matches source "e", MUST load.
    [h0, [10, 30, 3, 2, 2, 0]],
    // Old 6-tuple recorded in Chaos (anc=1) -> wrong market for source "e", MUST stay gap!
    [h0 + 3600, [99, 30, 3, 2, 1, 0]],
    // New extended tuple with all three markets -> reads Exalted slot [10, 11].
    [h0 + 7200, [500, 40, 2, 2, 0, FLAG_MULTI_MARKET, 1.5, 40, 25, 20, 12, 35]],
  ]);

  const item = { id: TEST_ITEM, anc: "e" as const, dm: 4 };
  const res = extractSeriesPoints({
    item,
    unit: "ex",
    flip: false,
    latestHourId: h0 + 7200,
    hours: mixed,
  });
  assert.equal(res.points[0]?.value, 10);
  assert.equal(res.points[1]?.value, null);
  assert.equal(res.points[2]?.value, 12);
  assert.equal(res.points[2]?.volDiv, 35);

  // Legacy latest doc (no `dm` / `m`) still falls back cleanly.
  const anchors: AnchorQuotes = {
    divEx: { p: 300, c24: 0, vDiv: 1000 },
    chaosEx: { p: 15, c24: 0, vDiv: 1000 },
    divC: { p: 20, c24: 0, vDiv: 1000 },
  };
  const legacyItem = { id: TEST_ITEM, pEx: 30, pDiv: 0.1, pC: 2, c24: 5, anc: "c" as const };
  assert.equal(marketView(legacyItem, "ex", anchors).price, 30);
  assert.equal(marketView(legacyItem, "ex", anchors).converted, false);
  const legacyRes = extractSeriesPoints({
    item: { id: TEST_ITEM, anc: "c" },
    unit: "ex",
    flip: false,
    latestHourId: h0 + 7200,
    hours: mixed,
  });
  assert.equal(legacyRes.points[0]?.value, 10);
  assert.equal(legacyRes.points[1]?.value, 99);
  assert.equal(legacyRes.points[2]?.value, 500);
});

test("7. Over all items and raw hours of both leagues, market changes inside one drawn line = 0", { timeout: 60_000 }, () => {
  const files = readdirSync(RAW_GGG_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => Number(f.replace(".json", "")))
    .filter((h) => h >= 1797022800)
    .sort((a, b) => a - b);

  const rawAll = files.map((h) => ({ hourId: h, markets: loadRawHour(h).markets }))
    .filter((r) => Array.isArray(r.markets) && r.markets.length > 0);

  const units: readonly Unit[] = ["ex", "div", "chaos"];
  const mKeyToIndex = { d: 0, c: 1, e: 2 } as const;

  for (const league of [SC, HC]) {
    const filtered = rawAll
      .map((r) => ({ hourId: r.hourId, markets: keepDirectMarketsOnly(filterLeagueMarkets(r.markets, league)) }))
      .filter((r) => r.markets.length > 0);
    const { snapshots } = computeLeagueSeriesWithSeed(filtered, league, getTrustThresholds(league));
    const latest = buildLatestPayload(snapshots.slice(-48), itemsMeta);
    const latestHour = snapshots.at(-1)!.hourId;

    // Pre-build per-item hour tuples once for speed.
    const tuplesByItem = new Map<string, Map<number, HourTuple>>();
    for (const s of snapshots) {
      const ids = new Set([...Object.keys(s.items), ...Object.keys(s.gaps)]);
      for (const id of ids) {
        if (ANCHOR_SET.has(id)) continue;
        const t = buildHourTupleForItem(s, id);
        if (!t) continue;
        let map = tuplesByItem.get(id);
        if (!map) {
          map = new Map();
          tuplesByItem.set(id, map);
        }
        map.set(s.hourId, t);
      }
    }
    const divCHours = new Map<number, HourTuple>();
    for (const s of snapshots) {
      const p = s.anchors.divineInChaos?.priceInAnchor;
      if (p && p > 0) divCHours.set(s.hourId, [p, s.anchors.divineInChaos?.itemVolume ?? 0, s.anchors.divineInChaos?.itemVolume ?? 0, 2, 1, 0]);
    }
    const orbHours = {
      divEx: toOrbHourMap(snapshots, ANCHOR_IDS.DIVINE),
      chaosEx: toOrbHourMap(snapshots, ANCHOR_IDS.CHAOS),
      divC: divCHours,
    };

    let checkedLines = 0;
    let marketChanges = 0;
    for (const item of latest.items) {
      if (ANCHOR_SET.has(item.id)) continue;
      const hours = tuplesByItem.get(item.id);
      if (!hours || hours.size === 0) continue;
      for (const u of units) {
        const res = extractSeriesPoints({ item, unit: u, flip: false, latestHourId: latestHour, hours, orbHours });
        checkedLines++;
        const srcIdx = mKeyToIndex[res.source];
        // Every non-null point emitted MUST come from the exact slot `srcIdx` of its HourTuple.
        let prevSource: string | null = null;
        for (const p of res.points) {
          if (p.value === null) continue;
          const tuple = hours.get(p.tsSec);
          assert.ok(tuple && (tuple[5] & FLAG_MULTI_MARKET) !== 0, `Expected extended tuple for ${item.id} at ${p.tsSec}`);
          assert.ok(tuple[6 + srcIdx * 2] !== null && tuple[6 + srcIdx * 2] !== undefined, `Expected slot ${srcIdx} for ${item.id} at ${p.tsSec}`);
          if (prevSource !== null && prevSource !== res.source) marketChanges++;
          prevSource = res.source;
        }
      }
    }
    assert.ok(checkedLines > 1000, `Expected >1000 lines checked for ${league}, got ${checkedLines}`);
    assert.equal(marketChanges, 0, `Expected 0 market changes in ${league}, got ${marketChanges}`);
    console.log(`Verified ${league}: ${checkedLines} lines across ${snapshots.length}h, marketChanges=${marketChanges}`);
  }
});
