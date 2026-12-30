import assert from "node:assert/strict";
import { test } from "node:test";
import { DESKTOP_LAYOUT, NARROW_LAYOUT, buildGapLine, gapOrbLabel } from "./gap-line.ts";
import { ANCHOR_IDS } from "./types.ts";
import type { AnchorQuotes, PricedItem } from "./units.ts";

// Real 2026-12-30T13:00:00Z (hourId 1798635600) SC anchors.
const ANCHORS: AnchorQuotes = {
  divEx: { p: 343.52, c24: -5.81, vDiv: 17874 },
  chaosEx: { p: 27.084, c24: 10.83, vDiv: 7128 },
  divC: { p: 13.795, c24: -15.41, vDiv: 644765 },
};

const REGAL: PricedItem = {
  id: "Metadata/Items/Currency/CurrencyUpgradeMagicToRare",
  pEx: 0.64905,
  pDiv: 0.0030717,
  pC: 0.030433,
  c24: -15.7,
  anc: "c",
  dm: 7,
  m: [
    [0.0030717, -10.8, 115, 2],
    [0.030433, -23.9, 126, 2],
    [0.64905, -5.2, 97, 2],
  ],
};

const VAAL: PricedItem = {
  id: "Metadata/Items/Currency/CurrencyCorrupt",
  pEx: 4.8027,
  pDiv: 0.011974,
  pC: 0.15004,
  c24: 0.3,
  anc: "c",
  dm: 7,
  m: [
    [0.011974, 10, 2018, 2],
    [0.15004, -9.5, 1936, 2],
    [4.8027, 4.4, 457, 2],
  ],
};

const OMEN_OF_LIGHT: PricedItem = {
  id: "Metadata/Items/Currency/OmenOnAnnulRemoveAbyssMod",
  pEx: 6526.5,
  pDiv: 24.344,
  pC: 329.59,
  c24: 16.8,
  anc: "d",
  dm: 7,
  m: [
    [24.344, 24, 133573, 2],
    [329.59, 5.1, 41930, 2],
    [6526.5, 18.8, 76, 2],
  ],
};

const ANNULMENT: PricedItem = {
  id: "Metadata/Items/Currency/CurrencyRemoveMod",
  pEx: 153.51,
  pDiv: 0.48346,
  pC: 6.4404,
  c24: -6.7,
  anc: "c",
  dm: 7,
  m: [
    [0.48346, 0.3, 36545, 2],
    [6.4404, -15.8, 23426, 2],
    [153.51, 3.2, 1306, 2],
  ],
};

const BAT_IDOL: PricedItem = {
  id: "Metadata/Items/SoulCores/IdolBat",
  pEx: 3274.7,
  pDiv: 9.5327,
  pC: 131.47,
  c24: 36.6,
  anc: "d",
  dm: 3,
  m: [
    [9.5327, 45, 4223, 2],
    [131.47, 9.1, 1515, 2],
    [1563, null, 0, 0, 0, 5],
  ],
};

const MIRROR: PricedItem = {
  id: "Metadata/Items/Currency/CurrencyDuplicate",
  pEx: 1233600,
  pDiv: 3591.1,
  pC: 49539,
  c24: 8.6,
  anc: "d",
  dm: 1,
  m: [
    [3591.1, 15.3, 186738, 2],
    [4000, null, 0, 0, 0, 109],
  ],
};

const near = (actual: number, expected: number, eps = 0.01): void => {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} within ${eps} of ${expected}`);
};

test("Regal Orb: Exalted lowest, Chaos +17%, Divine +63%, inverted, proportional desktop / clamped narrow", () => {
  const line = buildGapLine(REGAL, ANCHORS);
  assert.ok(line);
  assert.equal(line.samePrice, false);
  assert.equal(line.widthRem, DESKTOP_LAYOUT.maxRem);
  assert.equal(line.widthNarrowRem, NARROW_LAYOUT.maxRem);

  assert.deepEqual(
    line.orbs.map((o) => [o.unit, o.caption, o.isLowest, o.isHighest, o.inverted]),
    [
      ["ex", "lowest", true, false, true],
      ["chaos", "+17%", false, false, true],
      ["div", "+63%", false, true, true],
    ],
  );
  near(line.orbs[0]!.shownPrice, 1.5407, 0.001);
  near(line.orbs[1]!.shownPrice, 32.859, 0.01);
  near(line.orbs[2]!.shownPrice, 325.55, 0.05);

  assert.equal(line.orbs[0]!.xRem, 0);
  near(line.orbs[1]!.xRem, 9.107, 0.01);
  assert.equal(line.orbs[2]!.xRem, 34);

  assert.equal(line.orbs[0]!.xNarrowRem, 0);
  assert.equal(line.orbs[1]!.xNarrowRem, 5.4);
  assert.equal(line.orbs[2]!.xNarrowRem, 16.5);
});

test("Vaal Orb: Chaos lowest, Divine +10%, Exalted +29%", () => {
  const line = buildGapLine(VAAL, ANCHORS);
  assert.ok(line);
  assert.deepEqual(
    line.orbs.map((o) => [o.unit, o.caption, o.inverted]),
    [
      ["chaos", "lowest", true],
      ["div", "+10%", true],
      ["ex", "+29%", false],
    ],
  );
  near(line.orbs[0]!.shownPrice, 6.6649, 0.001);
  near(line.orbs[1]!.shownPrice, 83.514, 0.01);
  near(line.orbs[2]!.shownPrice, 4.8027, 0.001);
  assert.equal(line.orbs[2]!.isHighest, true);
});

test("Orb of Annulment: Exalted lowest, Chaos +4%, Divine +8%, minimum 13rem width evenly spaced", () => {
  const line = buildGapLine(ANNULMENT, ANCHORS);
  assert.ok(line);
  assert.deepEqual(
    line.orbs.map((o) => [o.unit, o.caption, o.inverted]),
    [
      ["ex", "lowest", false],
      ["chaos", "+4%", false],
      ["div", "+8%", true],
    ],
  );
  near(line.orbs[0]!.shownPrice, 153.51, 0.01);
  near(line.orbs[1]!.shownPrice, 6.4404, 0.001);
  near(line.orbs[2]!.shownPrice, 2.0684, 0.001);

  assert.equal(line.widthRem, 13);
  assert.deepEqual(line.orbs.map((o) => o.xRem), [0, 6.5, 13]);
  assert.equal(line.widthNarrowRem, 10.8);
  assert.deepEqual(line.orbs.map((o) => o.xNarrowRem), [0, 5.4, 10.8]);
});

test("Bat Idol: Chaos and Divine same price, nothing green, minimum two-orb width", () => {
  const line = buildGapLine(BAT_IDOL, ANCHORS);
  assert.ok(line);
  assert.equal(line.samePrice, true);
  assert.deepEqual(
    line.orbs.map((o) => [o.unit, o.caption, o.isLowest, o.isHighest, o.inverted]),
    [
      ["chaos", "same price", true, false, false],
      ["div", "same price", false, false, false],
    ],
  );
  near(line.orbs[0]!.shownPrice, 131.47, 0.01);
  near(line.orbs[1]!.shownPrice, 9.5327, 0.001);
  assert.equal(line.widthRem, 6.5);
  assert.deepEqual(line.orbs.map((o) => o.xRem), [0, 6.5]);
  assert.equal(line.widthNarrowRem, 5.4);
  assert.deepEqual(line.orbs.map((o) => o.xNarrowRem), [0, 5.4]);
});

test("Omen of Light: middle orb clamped left away from Divine by minStepRem", () => {
  const line = buildGapLine(OMEN_OF_LIGHT, ANCHORS);
  assert.ok(line);
  assert.deepEqual(
    line.orbs.map((o) => [o.unit, o.caption, o.inverted]),
    [
      ["ex", "lowest", false],
      ["chaos", "+26%", false],
      ["div", "+28%", false],
    ],
  );
  near(line.widthRem, 19.131, 0.01);
  near(line.orbs[2]!.xRem - line.orbs[1]!.xRem, 6.5, 0.0001);
  assert.ok(line.orbs[1]!.xRem >= 6.5);
  assert.equal(line.widthNarrowRem, 10.8);
  assert.deepEqual(line.orbs.map((o) => o.xNarrowRem), [0, 5.4, 10.8]);
});

test("fewer than two eligible orbs or legacy item returns null", () => {
  assert.equal(buildGapLine(MIRROR, ANCHORS), null);
  assert.equal(buildGapLine({ ...REGAL, dm: undefined }, ANCHORS), null);
  assert.equal(buildGapLine({ ...REGAL, m: undefined }, ANCHORS), null);
});

test("thin, gap, and unusual markets are left out", () => {
  const thinEx: PricedItem = {
    ...REGAL,
    m: [
      [0.0030717, -10.8, 115, 2],
      [0.030433, -23.9, 126, 2],
      [0.64905, -5.2, 10, 1],
    ],
  };
  const lineThin = buildGapLine(thinEx, ANCHORS);
  assert.ok(lineThin);
  assert.deepEqual(lineThin.orbs.map((o) => o.unit), ["chaos", "div"]);

  const unusualChaos: PricedItem = {
    ...REGAL,
    m: [
      [0.0030717, -10.8, 115, 2],
      [0.030433, -23.9, 126, 2, 1],
      [0.64905, -5.2, 97, 2],
    ],
  };
  const lineUnusual = buildGapLine(unusualChaos, ANCHORS);
  assert.ok(lineUnusual);
  assert.deepEqual(lineUnusual.orbs.map((o) => o.unit), ["ex", "div"]);

  const gapAndThin: PricedItem = {
    ...REGAL,
    m: [
      [0.0030717, -10.8, 115, 2],
      [0.030433, -23.9, 0, 0],
      [0.64905, -5.2, 10, 1],
    ],
  };
  assert.equal(buildGapLine(gapAndThin, ANCHORS), null);
});

test("non-direct markets (dm bit unset) are left out", () => {
  const onlyDivAndEx: PricedItem = { ...REGAL, dm: 5 };
  const line = buildGapLine(onlyDivAndEx, ANCHORS);
  assert.ok(line);
  assert.deepEqual(line.orbs.map((o) => o.unit), ["ex", "div"]);

  const onlyDiv: PricedItem = { ...REGAL, dm: 1 };
  assert.equal(buildGapLine(onlyDiv, ANCHORS), null);
});

test("missing orb rate drops only that orb and returns null if fewer than two remain", () => {
  const noDivC: AnchorQuotes = { ...ANCHORS, divC: { p: null, c24: null, vDiv: 0 } };
  const line = buildGapLine(REGAL, noDivC);
  assert.ok(line);
  assert.deepEqual(line.orbs.map((o) => o.unit), ["ex", "div"]);

  const noRates: AnchorQuotes = {
    ...ANCHORS,
    divC: { p: null, c24: null, vDiv: 0 },
    divEx: { p: 0, c24: null, vDiv: 0 },
  };
  assert.equal(buildGapLine(REGAL, noRates), null);
});

test("same price threshold sits at 1%", () => {
  const under1: PricedItem = {
    id: "Metadata/Items/TestUnder1",
    pEx: 343.52,
    pDiv: 1,
    pC: 13.795,
    c24: 0,
    anc: "d",
    dm: 3,
    m: [
      [1.009, 0, 100, 2],
      [13.795, 0, 100, 2],
    ],
  };
  const lineUnder = buildGapLine(under1, ANCHORS);
  assert.ok(lineUnder);
  assert.equal(lineUnder.samePrice, true);
  assert.deepEqual(lineUnder.orbs.map((o) => [o.caption, o.isHighest]), [
    ["same price", false],
    ["same price", false],
  ]);

  const at1: PricedItem = {
    ...under1,
    m: [
      [1.01, 0, 100, 2],
      [13.795, 0, 100, 2],
    ],
  };
  const lineAt = buildGapLine(at1, ANCHORS);
  assert.ok(lineAt);
  assert.equal(lineAt.samePrice, false);
  assert.deepEqual(lineAt.orbs.map((o) => [o.caption, o.isHighest]), [
    ["lowest", false],
    ["+1%", true],
  ]);
});

test("turned-around price and accessible labels match prompt phrasing", () => {
  const regal = buildGapLine(REGAL, ANCHORS)!;
  assert.equal(
    gapOrbLabel(regal.orbs[0]!, "Regal Orb", "Exalted Orb", "1.54"),
    "1 Exalted Orb buys 1.54 Regal Orb. Lowest price.",
  );
  assert.equal(
    gapOrbLabel(regal.orbs[2]!, "Regal Orb", "Divine Orb", "326"),
    "1 Divine Orb buys 326 Regal Orb. Worth 63% more than the lowest price.",
  );

  const bat = buildGapLine(BAT_IDOL, ANCHORS)!;
  assert.equal(
    gapOrbLabel(bat.orbs[0]!, "Bat Idol", "Chaos Orb", "131"),
    "1 Bat Idol costs 131 Chaos Orb. Same price.",
  );

  const midZero: PricedItem = {
    id: "Metadata/Items/TestMidZero",
    pEx: 343.52,
    pDiv: 1,
    pC: 13.795,
    c24: 0,
    anc: "d",
    dm: 7,
    m: [
      [1.05, 0, 100, 2],
      [13.795 * 1.002, 0, 100, 2],
      [343.52, 0, 100, 2],
    ],
  };
  const mz = buildGapLine(midZero, ANCHORS)!;
  assert.equal(mz.orbs[1]!.pct, 0);
  assert.equal(mz.orbs[1]!.isLowest, false);
  assert.equal(mz.orbs[1]!.isHighest, false);
  assert.equal(mz.orbs[1]!.caption, "lowest");
  assert.equal(mz.orbs[2]!.isHighest, true);
  assert.equal(mz.orbs[2]!.caption, "+5%");
  assert.equal(
    gapOrbLabel(mz.orbs[1]!, "Test Item", "Chaos Orb", "13.8"),
    "1 Test Item costs 13.8 Chaos Orb. Same as the lowest price.",
  );
});

test("the three orbs themselves never get a comparison line", () => {
  for (const id of [ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED]) {
    assert.equal(buildGapLine({ ...REGAL, id }, ANCHORS), null);
  }
});
