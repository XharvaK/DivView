import assert from "node:assert/strict";
import test from "node:test";
import { canReuseLatest, isLate, latestValidUntilSec, nextDueSec, oldPricesNote, retryDelaySec } from "./freshness.ts";
import { ANCHOR_IDS } from "./types.ts";
import { betterRoute, changeIn, invertChange, fromExalted, priceIn, sortPriceInEx, type AnchorQuotes } from "./units.ts";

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
  const h = 1798477200; // covers 17:00-18:00 UTC, replaced from 19:01
  assert.equal(nextDueSec(h), h + 7200 + 60);
  assert.equal(latestValidUntilSec(h, h + 3600 + 900), nextDueSec(h));
  assert.equal(latestValidUntilSec(h, nextDueSec(h) + 60), nextDueSec(h) + 180);
  assert.equal(latestValidUntilSec(h, nextDueSec(h) + 4 * 3600), nextDueSec(h) + 4 * 3600 + 600);
  assert.equal(isLate(h, h + 3600 + 2 * 3600), false);
  assert.equal(isLate(h, h + 3600 + 4 * 3600), true);
});

test("a saved copy never keeps a page on old prices", () => {
  const h = 1798635600; // 30 Dec 2026, 13:00-14:00 UTC
  const now = h + 59 * 3600;
  // Saved with the clock a week ahead: not reused, neither by a new page nor by an open one.
  for (const firstLook of [true, false]) assert.equal(canReuseLatest(h, now + 7 * 86400, now, firstLook), false);
  // Hours late, a new page asks for itself. An open one waits 10 minutes between two questions.
  assert.equal(canReuseLatest(h, now - 60, now, true), false);
  assert.equal(canReuseLatest(h, now - 60, now, false), true);
  assert.equal(canReuseLatest(h, now - 601, now, false), false);
  // While nothing newer can exist, every page shares the copy.
  const fresh = h + 3600 + 900;
  assert.equal(canReuseLatest(h, fresh - 600, fresh, true), true);
  assert.equal(canReuseLatest(h, Number.NaN, fresh, true), false);
});

test("old prices are called late only after a recent answer said so", () => {
  const h = 1798635600; // 30 Dec 2026, 13:00-14:00 UTC
  const now = h + 28 * 3600;
  assert.equal(oldPricesNote(h, { answeredSec: 0, failures: 5 }, h + 3 * 3600), "none");
  // Woke up: the last answer is from yesterday.
  const slept = h + 2 * 3600;
  assert.equal(oldPricesNote(h, { answeredSec: slept, failures: 0 }, now), "checking");
  assert.equal(oldPricesNote(h, { answeredSec: slept, failures: 1 }, now), "checking");
  assert.equal(oldPricesNote(h, { answeredSec: slept, failures: 2 }, now), "offline");
  assert.equal(oldPricesNote(h, { answeredSec: now, failures: 0 }, now), "late");
  // While prices are late the page asks every 10 minutes. The note must not change in between.
  const nextAsk = latestValidUntilSec(h, now);
  assert.equal(oldPricesNote(h, { answeredSec: now, failures: 0 }, nextAsk + 60), "late");
  assert.equal(oldPricesNote(h, { answeredSec: now, failures: 3 }, nextAsk + 600), "offline");
});

test("failed requests are repeated within seconds, then every half minute", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 50].map(retryDelaySec), [5, 10, 20, 30, 30, 30]);
});

test("sortPriceInEx sorts Divine-denominated rows by their shown Divine price", () => {
  const omenOfLight = {
    id: "Metadata/Items/Currency/OmenLight",
    pEx: 6000, // lower Exalted-market pEx
    pDiv: 22.6,
    pC: 450,
    c24: 0,
    anc: "d" as const,
    dm: 7,
    m: [[22.6, 0, 100, 2], [450, 0, 50, 2], [6000, 0, 10, 1]] as [number, number, number, 2 | 1][],
  };
  const arbiterKey = {
    id: "Metadata/Items/Currency/ArbiterKey",
    pEx: 6887, // higher Exalted-market pEx, but shown as 19.2 Div!
    pDiv: 19.2,
    pC: 390,
    c24: 0,
    anc: "d" as const,
    dm: 7,
    m: [[19.2, 0, 100, 2], [390, 0, 50, 2], [6887, 0, 10, 1]] as [number, number, number, 2 | 1][],
  };
  const sOmen = sortPriceInEx(omenOfLight, anchors)!;
  const sKey = sortPriceInEx(arbiterKey, anchors)!;
  assert.ok(sOmen > sKey, `Expected Omen (${sOmen}) > Key (${sKey})`);
  near(sOmen, 22.6 * anchors.divEx.p!, 0.1);
  near(sKey, 19.2 * anchors.divEx.p!, 0.1);
});
