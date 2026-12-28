import assert from "node:assert/strict";
import test from "node:test";
import { buildCandles, niceTicks, type HourPoint } from "./candles.ts";

process.env["TZ"] = "UTC";

const MON = Date.UTC(2026, 11, 28) / 1000; // Monday 2026-12-28T00:00Z

function pts(start: number, values: Array<number | null>, extra: Partial<HourPoint> = {}): HourPoint[] {
  return values.map((value, i) => ({
    tsSec: start + i * 3600,
    value,
    volDiv: value === null ? 0 : 10,
    trust: value === null ? 0 : 2,
    unusual: false,
    ...extra,
  }));
}

test("1h candle opens at the previous average and closes at its own", () => {
  const c = buildCandles(pts(MON, [100, 110, 90]), "1h");
  assert.deepEqual(c.map((x) => [x.open, x.high, x.low, x.close]), [
    [100, 100, 100, 100],
    [100, 110, 100, 110],
    [110, 110, 90, 90],
  ]);
});

test("empty hours keep their slot and the next candle opens at the last known price", () => {
  const c = buildCandles(pts(MON, [100, null, null, 120]), "1h");
  assert.equal(c.length, 4);
  assert.equal(c[1]!.close, null);
  assert.deepEqual([c[3]!.open, c[3]!.close], [100, 120]);
});

test("4h candles use local 0/4/8 boundaries, sum volume and track high and low", () => {
  const c = buildCandles(pts(MON + 2 * 3600, [10, 12, 11, 15, 9, 13]), "4h");
  assert.equal(c.length, 2);
  assert.deepEqual([c[0]!.open, c[0]!.high, c[0]!.low, c[0]!.close, c[0]!.hours], [10, 12, 10, 12, 2]);
  assert.deepEqual([c[1]!.open, c[1]!.high, c[1]!.low, c[1]!.close, c[1]!.volDiv], [12, 15, 9, 13, 40]);
  assert.equal(c[1]!.endSec, MON + 8 * 3600);
});

test("days split at midnight and weeks on Monday", () => {
  const p = pts(MON - 3 * 3600, [1, 2, 3, 4, 5]);
  assert.deepEqual(buildCandles(p, "1d").map((c) => c.hours), [3, 2]);
  assert.deepEqual(buildCandles(p, "1w").map((c) => c.close), [3, 5]);
  assert.equal(buildCandles(pts(MON, Array(24 * 7).fill(1)), "1w").length, 1);
});

test("unusual prices never shape a candle or the next open", () => {
  const p = pts(MON, [100, 900, 104]);
  p[1]!.unusual = true;
  const h = buildCandles(p, "1h");
  assert.deepEqual([h[1]!.close, h[1]!.unusual, h[2]!.open], [null, 900, 100]);
  assert.equal(buildCandles(p, "4h")[0]!.high, 104);
});

test("axis steps are round and inside the range", () => {
  assert.deepEqual(niceTicks(339, 390, 5).ticks, [340, 350, 360, 370, 380, 390]);
  const small = niceTicks(0.0026, 0.0031, 5);
  assert.deepEqual(small.ticks, [0.0026, 0.0027, 0.0028, 0.0029, 0.003, 0.0031]);
  assert.equal(small.decimals, 4);
  assert.equal(niceTicks(2.2, 4.4, 5).decimals, 1);
});
