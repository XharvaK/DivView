import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildCandles, type HourPoint } from "./candles.ts";
import { candleUsualRange, hourlyUsualRange } from "./usual-range.ts";

const REGAL = "Metadata/Items/Currency/CurrencyUpgradeMagicToRare";
const EX = "Metadata/Items/Currency/CurrencyAddModToRare";
const DIV = "Metadata/Items/Currency/CurrencyModValues";
const CHAOS = "Metadata/Items/Currency/CurrencyRerollRare";
const REF_END = Date.UTC(2026, 11, 30, 11, 0, 0) / 1000;

interface RawMarket {
  league: string;
  market_pair: [string, string];
  volume_traded: Record<string, number>;
}

function loadRawSeries(baseId: string, quoteId: string, invert = false): HourPoint[] {
  const out: HourPoint[] = [];
  for (let h = REF_END - 23 * 3600; h <= REF_END; h += 3600) {
    const raw = JSON.parse(readFileSync(`data/raw/ggg/${h}.json`, "utf8")) as { markets: RawMarket[] };
    let price: number | null = null;
    for (const m of raw.markets) {
      if (m.league !== "Conquerors of Wraeclast") continue;
      const [a, b] = m.market_pair;
      const va = m.volume_traded[a];
      const vb = m.volume_traded[b];
      if (!va || !vb) continue;
      if (a === baseId && b === quoteId) price = vb / va;
      else if (a === quoteId && b === baseId) price = va / vb;
      if (price !== null) break;
    }
    if (price !== null && invert) price = 1 / price;
    out.push({ tsSec: h, value: price, volDiv: 100, trust: price === null ? 0 : 2, unusual: false });
  }
  return out;
}

const pt = (tsSec: number, value: number | null, unusual = false): HourPoint => ({
  tsSec,
  value,
  volDiv: value === null ? 0 : 100,
  trust: value === null ? 0 : 2,
  unusual,
});

const near = (actual: number, expected: number, eps = 1e-4): void => {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} within ${eps} of ${expected}`);
};

test("matches the three raw-feed 24h references ending 2026-12-30T11:00Z", () => {
  const regal = loadRawSeries(REGAL, EX);
  const regalBand = hourlyUsualRange(regal).get(REF_END);
  assert.ok(regalBand);
  near(regalBand.low, 0.55333);
  near(regalBand.mean, 0.67363);
  near(regalBand.high, 0.79393);

  const regalInv = loadRawSeries(REGAL, EX, true);
  const regalInvBand = hourlyUsualRange(regalInv).get(REF_END);
  assert.ok(regalInvBand);
  near(regalInvBand.low, 1.2333);
  near(regalInvBand.mean, 1.4962);
  near(regalInvBand.high, 1.7591);

  const divC = loadRawSeries(DIV, CHAOS);
  const divCBand = hourlyUsualRange(divC).get(REF_END);
  assert.ok(divCBand);
  near(divCBand.low, 11.935, 1e-3);
  near(divCBand.mean, 14.597, 1e-3);
  near(divCBand.high, 17.258, 1e-3);
});

test("constant price gives zero-width band equal to the price", () => {
  const base = 1_700_000_000;
  const pts = Array.from({ length: 24 }, (_, i) => pt(base + i * 3600, 42));
  const band = hourlyUsualRange(pts).get(base + 23 * 3600);
  assert.deepEqual(band, { low: 42, mean: 42, high: 42 });
});

test("gaps and unusual prices are excluded from the calculation", () => {
  const base = 1_700_000_000;
  const pts = Array.from({ length: 24 }, (_, i) => {
    const t = base + i * 3600;
    if (i === 2 || i === 5) return pt(t, null);
    if (i === 10 || i === 15) return pt(t, 10_000, true);
    return pt(t, i % 2 === 0 ? 10 : 12);
  });
  const band = hourlyUsualRange(pts).get(base + 23 * 3600);
  assert.ok(band);
  assert.ok(band.mean > 10 && band.mean < 12);
  assert.ok(band.high < 15);
});

test("requires at least 18 usable hours (17 returns null, 18 computes band)", () => {
  const base = 1_700_000_000;
  const pts17 = Array.from({ length: 24 }, (_, i) => pt(base + i * 3600, i < 17 ? 10 : null));
  assert.equal(hourlyUsualRange(pts17).get(base + 23 * 3600), null);

  const pts18 = Array.from({ length: 24 }, (_, i) => pt(base + i * 3600, i < 18 ? 10 : null));
  assert.deepEqual(hourlyUsualRange(pts18).get(base + 23 * 3600), { low: 10, mean: 10, high: 10 });
});

test("uses 24 clock hours rather than point count", () => {
  const base = 1_700_000_000;
  // 18 usable points spanning 25 clock hours: hour 0 falls outside [hour 1, hour 24].
  const pts: HourPoint[] = [pt(base, 100)];
  for (let i = 1; i <= 17; i++) pts.push(pt(base + i * 3600, 10));
  for (let i = 18; i <= 24; i++) pts.push(pt(base + i * 3600, null));
  assert.equal(hourlyUsualRange(pts).get(base + 24 * 3600), null);

  // At hour 23, hour 0 is still inside the 24-clock-hour window [hour 0, hour 23], so 18 points qualify.
  const at23 = hourlyUsualRange(pts).get(base + 23 * 3600);
  assert.ok(at23);
  near(at23.mean, (100 + 17 * 10) / 18);
});

test("turned-around pair computes from inverted prices rather than inverting finished edges", () => {
  const regal = loadRawSeries(REGAL, EX);
  const direct = hourlyUsualRange(regal).get(REF_END)!;
  const inverted = hourlyUsualRange(loadRawSeries(REGAL, EX, true)).get(REF_END)!;
  // Naive inversion of finished edges gives 1 / 0.79393 = 1.2596 and 1 / 0.55333 = 1.8072.
  assert.ok(Math.abs(inverted.low - 1 / direct.high) > 0.02);
  assert.ok(Math.abs(inverted.high - 1 / direct.low) > 0.04);
});

test("lower edge is floored at 1% of the mean", () => {
  const base = 1_700_000_000;
  const pts = Array.from({ length: 24 }, (_, i) => pt(base + i * 3600, i === 23 ? 1000 : 1));
  const band = hourlyUsualRange(pts).get(base + 23 * 3600);
  assert.ok(band);
  // Population SD >> mean, so mean - 2*sd is strongly negative before the 1% floor.
  assert.equal(band.low, band.mean * 0.01);
  assert.ok(band.low > 0);
});

test("4H candle uses its last hour (including partial candle) and D/W return null", () => {
  // Align to UTC midnight (local time offset doesn't affect 4H bucket boundaries at multiples of 4h).
  const start = new Date(2026, 11, 29, 0, 0, 0, 0).getTime() / 1000;
  // 26 hourly points: hours 0..23 -> 6 full 4H candles; hours 24..25 -> partial 7th 4H candle.
  const pts = Array.from({ length: 26 }, (_, i) => pt(start + i * 3600, 10 + i));
  const byHour = hourlyUsualRange(pts);

  const c1h = buildCandles(pts, "1h");
  const b1h = candleUsualRange(pts, c1h, "1h");
  assert.ok(b1h);
  assert.equal(b1h.length, c1h.length);
  assert.equal(b1h[16], null);
  assert.deepEqual(b1h[17], byHour.get(start + 17 * 3600));

  const c4h = buildCandles(pts, "4h");
  const b4h = candleUsualRange(pts, c4h, "4h");
  assert.ok(b4h);
  assert.equal(b4h.length, c4h.length);
  assert.deepEqual(b4h[4], byHour.get(start + 19 * 3600));
  assert.deepEqual(b4h[5], byHour.get(start + 23 * 3600));
  assert.deepEqual(b4h[6], byHour.get(start + 25 * 3600));

  assert.equal(candleUsualRange(pts, buildCandles(pts, "1d"), "1d"), null);
  assert.equal(candleUsualRange(pts, buildCandles(pts, "1w"), "1w"), null);
});
