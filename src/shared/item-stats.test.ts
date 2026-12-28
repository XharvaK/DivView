import assert from "node:assert/strict";
import test from "node:test";
import { appendOrUpdateCurrentPoint, computeRangeExtremes, type StatPoint } from "./item-stats.ts";

function makeDaily(tsSec: number, label: string, value: number, volDiv = 100): StatPoint {
  return { tsSec, labelShort: label, labelFull: label, value, volDiv, trust: 2, unusual: false };
}

test("Fracturing Orb League regression: current price 4.32 replaces today avg 4.03 and sets Highest", () => {
  const daily = [
    makeDaily(1000, "Dec 26", 2.66),
    makeDaily(2000, "Dec 27", 2.97),
    makeDaily(3000, "Dec 28", 4.03, 500),
  ];
  const pts = appendOrUpdateCurrentPoint(
    daily,
    {
      tsSec: 3600,
      dayUtc: "2026-12-28",
      labelFull: "Mon 20:00",
      value: 4.32,
      isUnusual: false,
      isGap: false,
    },
    true,
    "2026-12-28",
  );

  assert.equal(pts.length, 3);
  assert.equal(pts[pts.length - 1]?.value, 4.32);
  assert.equal(pts[pts.length - 1]?.labelShort, "Now");
  assert.equal(pts[pts.length - 1]?.volDiv, 500);

  const ex = computeRangeExtremes(pts, 4.32, false);
  assert.equal(ex.lowest, 2.66);
  assert.equal(ex.highest, 4.32);
  assert.ok(ex.lowest !== null && ex.lowest <= 4.32);
  assert.ok(ex.highest !== null && ex.highest >= 4.32);
});

test("falling current price below daily averages lowers Lowest and ends chart at current", () => {
  const daily = [
    makeDaily(1000, "Dec 26", 3.1),
    makeDaily(2000, "Dec 27", 2.5),
  ];
  const pts = appendOrUpdateCurrentPoint(
    daily,
    {
      tsSec: 3600,
      dayUtc: "2026-12-28",
      labelFull: "Mon 20:00",
      value: 1.9,
      isUnusual: false,
      isGap: false,
    },
    true,
    "2026-12-27",
  );

  assert.equal(pts.length, 3);
  assert.equal(pts[2]?.value, 1.9);
  assert.equal(pts[2]?.labelShort, "Now");

  const ex = computeRangeExtremes(pts, 1.9, false);
  assert.equal(ex.lowest, 1.9);
  assert.equal(ex.highest, 3.1);
});

test("unusual current price does not distort daily chart or Lowest/Highest", () => {
  const daily = [
    makeDaily(1000, "Dec 26", 2.0),
    makeDaily(2000, "Dec 27", 2.5),
  ];
  const pts = appendOrUpdateCurrentPoint(
    daily,
    {
      tsSec: 3600,
      dayUtc: "2026-12-28",
      labelFull: "Mon 20:00",
      value: 99.0,
      isUnusual: true,
      isGap: false,
    },
    true,
    "2026-12-27",
  );
  assert.equal(pts.length, 2);
  const ex = computeRangeExtremes(pts, 99.0, true);
  assert.equal(ex.lowest, 2.0);
  assert.equal(ex.highest, 2.5);
});

test("computeRangeExtremes enforces Lowest <= current <= Highest even on hourly view", () => {
  const hourly = [
    makeDaily(1000, "18:00", 3.5),
    makeDaily(4600, "19:00", 3.8),
  ];
  const ex = computeRangeExtremes(hourly, 4.1, false);
  assert.equal(ex.lowest, 3.5);
  assert.equal(ex.highest, 4.1);
});
