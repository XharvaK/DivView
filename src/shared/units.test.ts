import assert from "node:assert/strict";
import test from "node:test";
import { isLate, latestValidUntilSec, nextDueSec } from "./freshness.ts";
import { ANCHOR_IDS } from "./types.ts";
import { betterRoute, changeIn, invertChange, fromExalted, priceIn, type AnchorQuotes } from "./units.ts";

// Real softcore values from 2026-12-28 17:00 UTC.
const anchors: AnchorQuotes = {
  divEx: { p: 358.72, c24: -2.35, vDiv: 17910 },
  chaosEx: { p: 19.059, c24: 17.02, vDiv: 5905 },
  divC: { p: 20.654, c24: -12.78, vDiv: 500290 },
};
const near = (a: number | null, b: number, tol = 0.1) =>
  assert.ok(a !== null && Math.abs(a - b) < tol, `${a} is not near ${b}`);

test("change follows the unit the price is shown in", () => {
  const frac = { id: "x", pEx: 1576.1, pDiv: 4.3937, pC: 82.7, c24: 53.53, anc: "d" as const };
  near(changeIn(frac, "ex", anchors), 53.53);
  near(changeIn(frac, "div", anchors), 57.23); // recomputed from the raw hourly history
  assert.equal(changeIn({ ...frac, c24: null }, "div", anchors), null);
});

test("Divine and Chaos use their direct market in both directions", () => {
  const div = { id: ANCHOR_IDS.DIVINE, pEx: 358.72, pDiv: 1, pC: 18.8, c24: -2.35, anc: "c" as const };
  const chaos = { id: ANCHOR_IDS.CHAOS, pEx: 19.059, pDiv: 0.0531, pC: 1, c24: 17.02, anc: "d" as const };
  assert.equal(priceIn(div, "chaos", anchors), 20.654);
  near(priceIn(chaos, "div", anchors), 1 / 20.654, 1e-6);
  assert.equal(changeIn(div, "chaos", anchors), -12.78);
  near(changeIn(chaos, "div", anchors), 14.65);
});

test("conversion follows the market an item was traded on", () => {
  const rates = { divEx: 358.72, chaosEx: 19.059, divC: 20.654 };
  // Concentrated Liquid Isolation, traded against Chaos: the collector stored 3.2991 Divine and 68.14 Chaos.
  near(fromExalted(1298.7, "c", "div", rates), 3.2991, 0.001);
  near(fromExalted(1298.7, "c", "chaos", rates), 68.14, 0.01);
  near(fromExalted(1576.1, "d", "div", rates), 4.3937, 0.001);
  near(fromExalted(1576.1, "d", "chaos", rates), 90.75, 0.01);
  near(fromExalted(1298.7, "e", "div", rates), 3.6204, 0.001);
  assert.equal(fromExalted(5, "c", "div", { ...rates, divC: null }), null);
  assert.equal(fromExalted(5, "c", "ex", { divEx: null, chaosEx: null, divC: null }), 5);
});

test("change of an item traded against Chaos leaves Exalted out", () => {
  const item = { id: "x", pEx: 1298.7, pDiv: 3.2991, pC: 68.14, c24: -20.92, anc: "c" as const };
  near(changeIn(item, "chaos", anchors), (0.7908 / 1.1702 - 1) * 100);
  near(changeIn(item, "div", anchors), (0.7908 / 1.1702 / 0.8722 - 1) * 100);
  const ex = { id: ANCHOR_IDS.EXALTED, pEx: 1, pDiv: 0.0028, pC: 0.0525, c24: 0, anc: "d" as const };
  near(changeIn(ex, "chaos", anchors), invertChange(17.02)!);
});

test("inverting a change", () => {
  near(invertChange(100), -50, 1e-9);
  near(invertChange(-50), 100, 1e-9);
  assert.equal(invertChange(-100), null);
});

test("route hint only when the detour is clearly better and liquid", () => {
  const r = betterRoute("div", "ex", anchors)!;
  assert.equal(r.via, "chaos");
  near(r.rate, 393.6, 0.2);
  near(r.gainPct, 9.7);
  assert.equal(betterRoute("ex", "div", anchors), null);
  assert.equal(betterRoute("div", "ex", { ...anchors, chaosEx: { ...anchors.chaosEx, vDiv: 10 } }), null);
});

test("latest prices are reused only until newer ones can exist", () => {
  const h = 1798477200; // covers 17:00-18:00 UTC, replaced from 19:12
  assert.equal(nextDueSec(h), h + 7200 + 720);
  assert.equal(latestValidUntilSec(h, h + 3600 + 900), nextDueSec(h));
  assert.equal(latestValidUntilSec(h, nextDueSec(h) + 60), nextDueSec(h) + 180);
  assert.equal(latestValidUntilSec(h, nextDueSec(h) + 4 * 3600), nextDueSec(h) + 4 * 3600 + 600);
  assert.equal(isLate(h, h + 3600 + 2 * 3600), false);
  assert.equal(isLate(h, h + 3600 + 4 * 3600), true);
});
