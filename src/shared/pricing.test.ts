import assert from "node:assert/strict";
import test from "node:test";
import {
  computeLeagueHour,
  computeLeagueSeries,
  extractPairQuote,
  getTrustThresholds,
  isPrivateLeague,
} from "./pricing.ts";
import { ANCHOR_IDS, type RawMarketRecord } from "./types.ts";

const LEAGUE = "Conquerors of Wraeclast";
const TEST_ITEM = "Metadata/Items/Currency/CurrencyTestOrb";

const REAL_DIV_EX_RECORD: RawMarketRecord = {
  league: LEAGUE,
  market_id:
    "Metadata/Items/Currency/CurrencyModValues|Metadata/Items/Currency/CurrencyAddModToRare",
  market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED],
  volume_traded: {
    [ANCHOR_IDS.DIVINE]: 16364,
    [ANCHOR_IDS.EXALTED]: 5641713,
  },
  lowest_stock: {
    [ANCHOR_IDS.DIVINE]: 2551,
    [ANCHOR_IDS.EXALTED]: 943980,
  },
  highest_stock: {
    [ANCHOR_IDS.DIVINE]: 3153,
    [ANCHOR_IDS.EXALTED]: 1019269,
  },
  lowest_ratio: {
    [ANCHOR_IDS.DIVINE]: 1,
    [ANCHOR_IDS.EXALTED]: 352,
  },
  highest_ratio: {
    [ANCHOR_IDS.DIVINE]: 1,
    [ANCHOR_IDS.EXALTED]: 305,
  },
};

function makeAnchors(divEx = 300, chaosEx = 15, divChaos = 20): RawMarketRecord[] {
  return [
    {
      league: LEAGUE,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.EXALTED]: 1000 * divEx },
    },
    {
      league: LEAGUE,
      market_id: `${ANCHOR_IDS.CHAOS}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.CHAOS]: 10000, [ANCHOR_IDS.EXALTED]: 10000 * chaosEx },
    },
    {
      league: LEAGUE,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.CHAOS}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.CHAOS]: 1000 * divChaos },
    },
  ];
}

function makePair(itemId: string, anchorId: string, itemVol: number, anchorVol: number): RawMarketRecord {
  return {
    league: LEAGUE,
    market_id: `${itemId}|${anchorId}`,
    market_pair: [itemId, anchorId],
    volume_traded: { [itemId]: itemVol, [anchorId]: anchorVol },
  };
}

test("real Divine/Exalted record yields 344.76 Exalted and sorts inverted ratio names", () => {
  const quote = extractPairQuote(
    REAL_DIV_EX_RECORD,
    ANCHOR_IDS.DIVINE,
    ANCHOR_IDS.EXALTED,
  );
  assert.ok(quote !== null);
  assert.equal(quote.price, 5641713 / 16364);
  assert.equal(Number(quote.price.toFixed(2)), 344.76);
  // lowest_ratio holds 352 and highest_ratio holds 305 in this record
  assert.equal(quote.min, 305);
  assert.equal(quote.max, 352);
  assert.equal(quote.baseVolume, 16364);
  assert.equal(quote.quoteVolume, 5641713);
});

test("both directions of market_pair yield identical price, extremes, and volume", () => {
  const reversed: RawMarketRecord = {
    ...REAL_DIV_EX_RECORD,
    market_id: `${ANCHOR_IDS.EXALTED}|${ANCHOR_IDS.DIVINE}`,
    market_pair: [ANCHOR_IDS.EXALTED, ANCHOR_IDS.DIVINE],
  };

  const forwardQuote = extractPairQuote(
    REAL_DIV_EX_RECORD,
    ANCHOR_IDS.DIVINE,
    ANCHOR_IDS.EXALTED,
  );
  const reverseQuote = extractPairQuote(
    reversed,
    ANCHOR_IDS.DIVINE,
    ANCHOR_IDS.EXALTED,
  );

  assert.ok(forwardQuote !== null);
  assert.ok(reverseQuote !== null);
  assert.deepEqual(reverseQuote, forwardQuote);
});

test("no trades (zero on both sides) returns null and never creates a zero price", () => {
  const zeroRecord: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${TEST_ITEM}|${ANCHOR_IDS.EXALTED}`,
    market_pair: [TEST_ITEM, ANCHOR_IDS.EXALTED],
    volume_traded: {
      [TEST_ITEM]: 0,
      [ANCHOR_IDS.EXALTED]: 0,
    },
    lowest_ratio: { [TEST_ITEM]: 1, [ANCHOR_IDS.EXALTED]: 10 },
    highest_ratio: { [TEST_ITEM]: 1, [ANCHOR_IDS.EXALTED]: 10 },
  };

  assert.equal(extractPairQuote(zeroRecord, TEST_ITEM, ANCHOR_IDS.EXALTED), null);

  const snapshot = computeLeagueHour(1766926800, LEAGUE, [REAL_DIV_EX_RECORD, zeroRecord]);
  assert.equal(snapshot.items[TEST_ITEM], undefined);
  assert.equal(snapshot.unpricedItems.includes(TEST_ITEM), false);
});

test("one side zero in volume_traded returns null and never divides by zero", () => {
  const oneZeroA: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${TEST_ITEM}|${ANCHOR_IDS.EXALTED}`,
    market_pair: [TEST_ITEM, ANCHOR_IDS.EXALTED],
    volume_traded: {
      [TEST_ITEM]: 0,
      [ANCHOR_IDS.EXALTED]: 500,
    },
  };
  const oneZeroB: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${TEST_ITEM}|${ANCHOR_IDS.CHAOS}`,
    market_pair: [TEST_ITEM, ANCHOR_IDS.CHAOS],
    volume_traded: {
      [TEST_ITEM]: 10,
      [ANCHOR_IDS.CHAOS]: 0,
    },
  };

  assert.equal(extractPairQuote(oneZeroA, TEST_ITEM, ANCHOR_IDS.EXALTED), null);
  assert.equal(extractPairQuote(oneZeroB, TEST_ITEM, ANCHOR_IDS.CHAOS), null);
});

test("deep market against Divine beats thin absurd market against Exalted", () => {
  const thinAbsurd: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${TEST_ITEM}|${ANCHOR_IDS.EXALTED}`,
    market_pair: [TEST_ITEM, ANCHOR_IDS.EXALTED],
    volume_traded: {
      [TEST_ITEM]: 1,
      [ANCHOR_IDS.EXALTED]: 99999,
    },
  };
  const deepDivine: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${TEST_ITEM}|${ANCHOR_IDS.DIVINE}`,
    market_pair: [TEST_ITEM, ANCHOR_IDS.DIVINE],
    volume_traded: {
      [TEST_ITEM]: 500,
      [ANCHOR_IDS.DIVINE]: 1000,
    },
  };

  const snapshot = computeLeagueHour(
    1766926800,
    LEAGUE,
    [REAL_DIV_EX_RECORD, thinAbsurd, deepDivine],
    { solidMinVolDiv: 25 },
  );
  const item = snapshot.items[TEST_ITEM];
  assert.ok(item !== undefined);
  assert.equal(item.sourceAnchor, ANCHOR_IDS.DIVINE);
  assert.equal(item.priceInDivine, 2);
  assert.equal(item.priceInExalted, 2 * (5641713 / 16364));
  assert.equal(item.trust, "solid");
  assert.equal(item.altMarkets.length, 1);
  assert.equal(item.altMarkets[0]?.anchorId, ANCHOR_IDS.EXALTED);
});

test("anchor triangular gap is preserved without forcing rates to match", () => {
  const divEx: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.EXALTED}`,
    market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED],
    volume_traded: { [ANCHOR_IDS.DIVINE]: 100, [ANCHOR_IDS.EXALTED]: 30000 },
  };
  const chaosEx: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${ANCHOR_IDS.CHAOS}|${ANCHOR_IDS.EXALTED}`,
    market_pair: [ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED],
    volume_traded: { [ANCHOR_IDS.CHAOS]: 1000, [ANCHOR_IDS.EXALTED]: 10000 },
  };
  const divChaos: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.CHAOS}`,
    market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS],
    volume_traded: { [ANCHOR_IDS.DIVINE]: 50, [ANCHOR_IDS.CHAOS]: 1600 },
  };

  const snapshot = computeLeagueHour(1766926800, LEAGUE, [divEx, chaosEx, divChaos]);
  assert.equal(snapshot.anchors.divineInExalted?.priceInAnchor, 300);
  assert.equal(snapshot.anchors.chaosInExalted?.priceInAnchor, 10);
  assert.equal(snapshot.anchors.divineInChaos?.priceInAnchor, 32);
  const gap = snapshot.anchors.triangleGapPct;
  assert.ok(gap !== null);
  assert.ok(Math.abs(gap - ((32 * 10) / 300 - 1) * 100) < 1e-9);

  // Divine keeps its own direct rates in both Exalted and Chaos.
  assert.equal(snapshot.items[ANCHOR_IDS.DIVINE]?.priceInExalted, 300);
  assert.equal(snapshot.items[ANCHOR_IDS.DIVINE]?.priceInChaos, 32);
});

test("private leagues with (PL12345) are skipped", () => {
  const plName = "Conquerors of Wraeclast (PL12345)";
  assert.equal(isPrivateLeague(plName), true);
  assert.equal(isPrivateLeague(LEAGUE), false);

  const plRecord: RawMarketRecord = {
    ...REAL_DIV_EX_RECORD,
    league: plName,
  };
  const snapshot = computeLeagueHour(1766926800, plName, [plRecord]);
  assert.equal(snapshot.anchors.divineInExalted, null);
  assert.equal(Object.keys(snapshot.items).length, 0);
});

test("traded item without a direct anchor market is recorded in unpricedItems", () => {
  const nonAnchorA = "Metadata/Items/Currency/NonAnchorA";
  const nonAnchorB = "Metadata/Items/Currency/NonAnchorB";
  const rec: RawMarketRecord = {
    league: LEAGUE,
    market_id: `${nonAnchorA}|${nonAnchorB}`,
    market_pair: [nonAnchorA, nonAnchorB],
    volume_traded: { [nonAnchorA]: 10, [nonAnchorB]: 20 },
  };
  const snapshot = computeLeagueHour(1766926800, LEAGUE, [REAL_DIV_EX_RECORD, rec]);
  assert.equal(snapshot.items[nonAnchorA], undefined);
  assert.equal(snapshot.items[nonAnchorB], undefined);
  assert.deepEqual(snapshot.unpricedItems, [nonAnchorA, nonAnchorB]);
});

test("24h anchor uses trailing window only and never looks at future hours", () => {
  const base = 1798400000;
  const hours = [
    // Hour 0: Chaos has 5 Div worth of trades (100 C = 5 Div at 20 C/Div).
    {
      hourId: base,
      markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.CHAOS, 100, 100)],
    },
    // Hour 1: 1-Div bulk trade appears, but Chaos still dominates 24h (5 Div vs 1 Div).
    {
      hourId: base + 3600,
      markets: [
        ...makeAnchors(),
        makePair(TEST_ITEM, ANCHOR_IDS.CHAOS, 100, 100),
        makePair(TEST_ITEM, ANCHOR_IDS.DIVINE, 1, 1),
      ],
    },
    // Hour 2: huge Divine volume in the future relative to Hours 0 and 1.
    {
      hourId: base + 7200,
      markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.DIVINE, 50, 50)],
    },
  ];

  const snaps = computeLeagueSeries(hours, LEAGUE);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.CHAOS);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.anchorChanged, false);

  // Hour 1 stays on Chaos (10 Div vs 1 Div) despite future Hour 2 having 50 Div on Divine.
  assert.equal(snaps[1]?.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.CHAOS);
  assert.equal(snaps[1]?.items[TEST_ITEM]?.priceInExalted, 15);
  assert.equal(snaps[1]?.items[TEST_ITEM]?.anchorChanged, false);

  // Hour 2 flips to Divine (51 Div vs 10 Div) and records anchorChanged.
  assert.equal(snaps[2]?.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.DIVINE);
  assert.equal(snaps[2]?.items[TEST_ITEM]?.anchorChanged, true);
  assert.equal(snaps[2]?.items[TEST_ITEM]?.previousAnchor, ANCHOR_IDS.CHAOS);
});

test("missing trade in 24h anchor creates a gap with lastKnown age instead of jumping markets", () => {
  const base = 1798400000;
  const hours = [
    {
      hourId: base,
      markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 500, 3000)],
    },
    // Hour 1: Exalted does not trade; a 1-Div bulk trade occurs. Must remain a gap!
    {
      hourId: base + 3600,
      markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.DIVINE, 1, 1)],
    },
    // Hour 2: Still no Exalted trade -> ageHours advances to 2.
    {
      hourId: base + 7200,
      markets: [...makeAnchors()],
    },
  ];

  const snaps = computeLeagueSeries(hours, LEAGUE);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.priceInExalted, 6);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.trust, "thin");

  assert.equal(snaps[1]?.items[TEST_ITEM], undefined);
  const gap1 = snaps[1]?.gaps[TEST_ITEM];
  assert.ok(gap1 !== undefined);
  assert.equal(gap1.selectedAnchor, ANCHOR_IDS.EXALTED);
  assert.equal(gap1.altMarkets.length, 1);
  assert.equal(gap1.lastKnown?.priceInExalted, 6);
  assert.equal(gap1.lastKnown?.ageHours, 1);

  const gap2 = snaps[2]?.gaps[TEST_ITEM];
  assert.ok(gap2 !== undefined);
  assert.equal(gap2.lastKnown?.ageHours, 2);
});

test("an old price keeps the orb it sold for and follows today's rates in the others", () => {
  const base = 1798400000;
  const [byChaos, byExalted, byDivine] = ["Chaos", "Exalted", "Divine"].map((n) => `${TEST_ITEM}${n}`) as [string, string, string];
  const hours = [
    {
      hourId: base,
      markets: [
        ...makeAnchors(300, 15, 20),
        makePair(byChaos, ANCHOR_IDS.CHAOS, 10, 10),
        makePair(byExalted, ANCHOR_IDS.EXALTED, 10, 60),
        makePair(byDivine, ANCHOR_IDS.DIVINE, 10, 20),
      ],
    },
    // Chaos doubles against Exalted while none of the items trade.
    { hourId: base + 3600, markets: makeAnchors(330, 30, 11) },
    // Not even the orbs trade: their newest known rates still count.
    { hourId: base + 7200, markets: [] },
  ];

  const snaps = computeLeagueSeries(hours, LEAGUE);
  for (const [i, age] of [[1, 1], [2, 2]] as const) {
    const prices = (id: string): Array<number | null | undefined> => {
      const last = snaps[i]!.gaps[id]!.lastKnown!;
      assert.equal(last.ageHours, age);
      return [last.priceInExalted, last.priceInDivine, last.priceInChaos];
    };
    assert.deepEqual(prices(byChaos), [30, 1 / 11, 1]);
    assert.deepEqual(prices(byExalted), [6, 6 / 330, 6 / 30]);
    assert.deepEqual(prices(byDivine), [660, 2, 22]);
  }
});

test("24h anchor expires volumes older than 24 hours", () => {
  const base = 1798400000;
  const hours = [];
  // Hour 0: 1h on Exalted (100 Div). Hours 1..2: 2h on Chaos (1 Div each).
  // Wait — under most-distinct-hours, Chaos already has 2 hours by Hour 2!
  // So give Exalted 3 distinct hours (0,1,2) and Chaos 3 distinct hours (3,4,5) with higher volume on Chaos after Hour 0 expires.
  // Actually cleaner: Exalted trades at Hours 0,1 (2 hours, 10 Div each), Chaos trades at Hours 1,2 (2 hours, 1 Div each) -> tie broken by Div (Exalted wins).
  // At Hour 24, Hour 0 falls out of [1, 24]: Exalted has 1 hour, Chaos has 2 hours -> Chaos wins!
  hours.push({
    hourId: base,
    markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 1000, 3000)],
  });
  hours.push({
    hourId: base + 3600,
    markets: [
      ...makeAnchors(),
      makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 1000, 3000),
      makePair(TEST_ITEM, ANCHOR_IDS.CHAOS, 20, 20),
    ],
  });
  for (let i = 2; i <= 23; i++) {
    hours.push({
      hourId: base + i * 3600,
      markets: [...makeAnchors()],
    });
  }
  hours.push({
    hourId: base + 24 * 3600,
    markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.CHAOS, 20, 20)],
  });

  const snaps = computeLeagueSeries(hours, LEAGUE);
  // Hour 23 includes [0..23]: Exalted 2h (20 Div) vs Chaos 1h (1 Div) -> Exalted wins, no trade => gap.
  assert.equal(snaps[23]?.items[TEST_ITEM], undefined);
  assert.equal(snaps[23]?.gaps[TEST_ITEM]?.selectedAnchor, ANCHOR_IDS.EXALTED);
  // Hour 24 covers [1..24]: Hour 0 dropped out, Chaos 2h vs Exalted 1h -> Chaos wins and switches!
  assert.equal(snaps[24]?.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.CHAOS);
  assert.equal(snaps[24]?.items[TEST_ITEM]?.anchorChanged, true);
  assert.equal(snaps[24]?.items[TEST_ITEM]?.previousAnchor, ANCHOR_IDS.EXALTED);
  assert.equal(snaps[24]?.items[TEST_ITEM]?.anchorHours24h, 2);
});

test("most distinct traded hours beats one absurd high-volume trade (Lesser Essence of Seeking case)", () => {
  const seekingId = "Metadata/Items/Currency/CurrencyLesserEssenceCritical";
  const base = 1798400000;
  const hours = [];
  // 10 hours on Exalted at ~8.3 Ex each (~0.5 Div/h total 5 Div), plus 1 absurd 222-Div Divine trade.
  for (let i = 0; i < 10; i++) {
    const markets = [...makeAnchors(350, 18, 19.5), makePair(seekingId, ANCHOR_IDS.EXALTED, 18, 150)];
    if (i === 5) {
      markets.push(makePair(seekingId, ANCHOR_IDS.DIVINE, 1, 222));
    }
    hours.push({ hourId: base + i * 3600, markets });
  }
  const snaps = computeLeagueSeries(hours, LEAGUE);
  const last = snaps[9]?.items[seekingId];
  assert.ok(last !== undefined);
  assert.equal(last.sourceAnchor, ANCHOR_IDS.EXALTED);
  assert.equal(last.anchorHours24h, 10);
  assert.ok(Math.abs((last.priceInExalted ?? 0) - 150 / 18) < 1e-6);
  assert.equal(last.isUnusual, false);
});

test("equal distinct traded hours breaks tie by Divine volume", () => {
  const base = 1798400000;
  const hours = [
    {
      hourId: base,
      markets: [
        ...makeAnchors(300, 15, 20),
        makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 300), // 1 Div
        makePair(TEST_ITEM, ANCHOR_IDS.CHAOS, 10, 60), // 3 Div
      ],
    },
  ];
  const snaps = computeLeagueSeries(hours, LEAGUE);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.sourceAnchor, ANCHOR_IDS.CHAOS);
  assert.equal(snaps[0]?.items[TEST_ITEM]?.anchorHours24h, 1);
});

test("prices >5x above or <1/5 below 24h median are flagged as unusual", () => {
  const base = 1798400000;
  const hours = [
    { hourId: base, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 100)] }, // 10 Ex
    { hourId: base + 3600, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 110)] }, // 11 Ex
    { hourId: base + 7200, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 100)] }, // 10 Ex
    { hourId: base + 10800, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 600)] }, // 60 Ex (>5x median 10.5)
    { hourId: base + 14400, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.EXALTED, 10, 15)] }, // 1.5 Ex (<0.2x median 10)
  ];
  const snaps = computeLeagueSeries(hours, LEAGUE);
  assert.equal(snaps[2]?.items[TEST_ITEM]?.isUnusual, false);
  assert.equal(snaps[3]?.items[TEST_ITEM]?.isUnusual, true);
  assert.equal(snaps[4]?.items[TEST_ITEM]?.isUnusual, true);
});

test("unified 25 Div/h solid threshold applies to both SC and HC", () => {
  assert.deepEqual(getTrustThresholds("Conquerors of Wraeclast"), { solidMinVolDiv: 25 });
  assert.deepEqual(getTrustThresholds("HC Conquerors of Wraeclast"), { solidMinVolDiv: 25 });

  const base = 1798400000;
  const hcSnaps = computeLeagueSeries(
    [{ hourId: base, markets: [...makeAnchors().map((m) => ({ ...m, league: "HC Conquerors of Wraeclast" })), { ...makePair(TEST_ITEM, ANCHOR_IDS.DIVINE, 10, 25), league: "HC Conquerors of Wraeclast" }] }],
    "HC Conquerors of Wraeclast",
  );
  assert.equal(hcSnaps[0]?.items[TEST_ITEM]?.trust, "solid");

  const scThin = computeLeagueSeries(
    [{ hourId: base, markets: [...makeAnchors(), makePair(TEST_ITEM, ANCHOR_IDS.DIVINE, 10, 24.9)] }],
    LEAGUE,
  );
  assert.equal(scThin[0]?.items[TEST_ITEM]?.trust, "thin");
});
