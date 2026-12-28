import assert from "node:assert/strict";
import test from "node:test";
import { bestTime, isInWindow, type BestTime } from "./best-time.ts";
import type { HourPoint } from "./candles.ts";

const START = Date.UTC(2026, 11, 1) / 1000;
const HOUR = 3600;

/** Repeatable noise between -1 and 1. */
function noise(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s / 2147483647) * 2 - 1;
  };
}

function days(n: number, price: (hourOfDay: number, i: number) => number | null, from = START): HourPoint[] {
  return Array.from({ length: n * 24 }, (_, i) => {
    const value = price(i % 24, i);
    return { tsSec: from + i * HOUR, value, volDiv: 10, trust: 2 as const, unusual: false };
  });
}

/** A daily wave of ±5% that is lowest around `low` and highest 12 hours later. */
const wave = (hour: number, low: number): number => 1 - 0.05 * Math.cos(((hour - low - 1) / 24) * 2 * Math.PI);
const at = (b: BestTime | null): [number, number] => {
  assert.ok(b);
  return [new Date(b.lowSec * 1000).getUTCHours(), new Date(b.highSec * 1000).getUTCHours()];
};
/** The top and bottom of a wave are flat, so with noise one hour off is still right. */
function near(b: BestTime | null, low: number, high: number): void {
  const off = (x: number, y: number): number => Math.min((x - y + 24) % 24, (y - x + 24) % 24);
  const [l, h] = at(b);
  assert.ok(off(l, low) <= 1 && off(h, high) <= 1, `cheap at ${l}, dear at ${h}`);
}
const end = (p: readonly HourPoint[]): number => p.at(-1)!.tsSec + 1.5 * HOUR;

test("finds the cheap and the dear part of the day, also while the price climbs", () => {
  const n = noise(7);
  const p = days(20, (h, i) => 300 * 1.002 ** i * wave(h, 5) * (1 + 0.01 * n()));
  const b = bestTime(p, end(p));
  near(b, 5, 17);
  assert.ok(b!.held / b!.days > 0.9 && b!.gapPct > 5, JSON.stringify(b));
});

test("turning the pair around swaps cheap and dear", () => {
  const p = days(20, (h) => 300 * wave(h, 5));
  const q = p.map((x) => ({ ...x, value: 1 / x.value! }));
  const [a, b] = [bestTime(p, end(p))!, bestTime(q, end(q))!];
  assert.deepEqual([b.lowSec, b.highSec], [a.highSec, a.lowSec]);
  assert.ok(Math.abs(a.gapPct - b.gapPct) < 1e-9);
});

test("follows the players when their habits change", () => {
  const n = noise(3);
  const p = days(35, (h, i) => 300 * wave(h, i < 15 * 24 ? 5 : 14) * (1 + 0.01 * n()));
  near(bestTime(p.slice(0, 15 * 24), START + 15 * 24 * HOUR), 5, 17);
  near(bestTime(p, end(p)), 14, 2);
});

test("says nothing once a pattern stops working", () => {
  const n = noise(11);
  let walk = 0;
  const p = days(35, (h, i) => {
    if (i < 18 * 24) return 300 * wave(h, 5);
    walk += 0.02 * n();
    return 300 * Math.exp(walk);
  });
  assert.ok(bestTime(p.slice(0, 18 * 24), START + 18 * 24 * HOUR));
  assert.equal(bestTime(p, end(p)), null);
});

test("rarely sees a pattern in prices that have none", () => {
  const n = noise(5);
  let found = 0;
  for (let k = 0; k < 300; k++) {
    let walk = 0;
    const p = days(20, () => Math.exp((walk += 0.03 * n())));
    if (bestTime(p, end(p))) found++;
  }
  assert.ok(found <= 15, `${found} of 300`);
});

test("needs enough days, enough trades and a gap worth waiting for", () => {
  const good = days(20, (h) => 300 * wave(h, 5));
  assert.equal(bestTime([], START), null);
  assert.equal(bestTime(good.slice(0, 10 * 24), START + 10 * 24 * HOUR), null);
  const tiny = days(20, (h) => 300 * (1 + (wave(h, 5) - 1) / 20));
  assert.equal(bestTime(tiny, end(tiny)), null);
  const rare = good.map((x, i) => (i % 9 === 0 ? x : { ...x, value: null }));
  assert.equal(bestTime(rare, end(rare)), null);
});

test("the windows are the running or the next ones", () => {
  const p = days(20, (h) => 300 * wave(h, 5));
  const day = START + 20 * 24 * HOUR;
  const during = bestTime(p, day + 6 * HOUR)!;
  assert.equal(during.lowSec, day + 5 * HOUR);
  assert.equal(isInWindow(during.lowSec, day + 6 * HOUR), true);
  const after = bestTime(p, day + 8 * HOUR)!;
  assert.equal(after.lowSec, day + 29 * HOUR);
  assert.equal(isInWindow(after.lowSec, day + 8 * HOUR), false);
});
