import { readFile } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { computeLeagueSeries, getTrustThresholds } from "../shared/pricing.ts";
import type { RawHourResponse } from "../shared/types.ts";
import { ITEMS_OUT_PATH, LEAGUES, PHASE1_META_PATH, RAW_GGG_DIR } from "./config.ts";
import {
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  filterLeagueMarkets,
  utcDay,
  type DailyItemPayload,
  type HistoryMonthPayload,
  type ItemCategory,
  type ItemMeta,
  type TodayCategoryPayload,
} from "./schema.ts";
import { encodeStateMarkets, keepDirectMarketsOnly } from "./store.ts";

function sz(obj: unknown): { raw: number; gz: number } {
  const s = typeof obj === "string" ? obj : JSON.stringify(obj);
  const buf = Buffer.from(s, "utf8");
  return { raw: buf.length, gz: gzipSync(buf).length };
}

const meta = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as { startHour48: number; latestHour: number };
const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;

const rawHours: Array<{ hourId: number; markets: RawHourResponse["markets"] }> = [];
for (let h = meta.startHour48; h <= meta.latestHour; h += 3600) {
  const raw = JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse;
  rawHours.push({ hourId: h, markets: raw.markets });
}

for (const league of LEAGUES) {
  const series = computeLeagueSeries(rawHours, league, getTrustThresholds(league));
  const latest = series[series.length - 1]!;
  const latestPayload = buildLatestPayload(series);
  const latestSz = sz(latestPayload);

  // Measure state_hours doc for latest hour (compact tuples)
  const stateMarkets = keepDirectMarketsOnly(filterLeagueMarkets(rawHours[rawHours.length - 1]!.markets, league));
  const stateTuples = encodeStateMarkets(stateMarkets);
  const stateSz = sz(stateTuples);

  // Measure today/{league}_{category} for a full 24h day (last 24 hours)
  const day = utcDay(latest.hourId);
  const daySnaps = series.filter((s) => utcDay(s.hourId) === day);
  const byCat = new Map<ItemCategory, TodayCategoryPayload>();
  for (const s of daySnaps) {
    const ids = new Set([...Object.keys(s.items), ...Object.keys(s.gaps)]);
    for (const id of ids) {
      const t = buildHourTupleForItem(s, id);
      if (!t) continue;
      const cat = classifyCategory(id, itemsMeta[id]?.itemClass);
      const p = byCat.get(cat) ?? { dayUtc: day, league, category: cat, items: {} };
      const m = p.items[id] ?? {};
      m[String(s.hourId)] = t;
      p.items[id] = m;
      byCat.set(cat, p);
    }
  }

  // Measure history/{league}_{item}_{month} across 48h and extrapolate linearly to 720h (30 days)
  const sampleItemId = "Metadata/Items/Currency/CurrencyFractureRare";
  const hist48: HistoryMonthPayload = {
    month: "2026-12",
    league,
    itemId: sampleItemId,
    hours: {},
  };
  for (const s of series) {
    const t = buildHourTupleForItem(s, sampleItemId);
    if (t) hist48.hours[String(s.hourId)] = t;
  }
  const hist48Sz = sz(hist48);
  const hoursFilled = Object.keys(hist48.hours).length;
  const est720Raw = hoursFilled > 0 ? Math.round((hist48Sz.raw / hoursFilled) * 720) : 0;
  // Build real 720h copy repeating entries for exact gzip measurement!
  const hist720: HistoryMonthPayload = { month: "2026-12", league, itemId: sampleItemId, hours: {} };
  const sampleTuple = Object.values(hist48.hours)[0] ?? [1000, 100, 100, 2, 0, 0];
  for (let i = 0; i < 720; i++) hist720.hours[String(meta.startHour48 + i * 3600)] = sampleTuple;
  const hist720Sz = sz(hist720);

  // Measure daily/{league}_{item} for 120 days (full league length)
  const daily120: DailyItemPayload = { league, itemId: sampleItemId, days: {} };
  for (let i = 0; i < 120; i++) {
    const d = new Date((meta.startHour48 + i * 86400) * 1000).toISOString().slice(0, 10);
    daily120.days[d] = [d, 1234.5, 4567.8, 3944, 24, 0];
  }
  const dailySz = sz(daily120);

  console.log(`\n=== Real doc sizes: ${league} ===`);
  console.log(`  latest/{slug}:          ${latestSz.raw.toLocaleString()} B raw, ${latestSz.gz.toLocaleString()} B gzip (${latestPayload.items.length} items, 48h anchor / 24h item spark)`);
  console.log(`  state_hours (1h):       ${stateSz.raw.toLocaleString()} B raw, ${stateSz.gz.toLocaleString()} B gzip (${stateTuples.length} traded direct tuples)`);
  console.log(`  today/{cat} (${daySnaps.length}h on ${day}):`);
  let totalTodayRaw = 0, totalTodayGz = 0;
  for (const [cat, p] of byCat) {
    const s = sz(p);
    totalTodayRaw += s.raw;
    totalTodayGz += s.gz;
    console.log(`    ${cat.padEnd(11)} ${String(Object.keys(p.items).length).padStart(3)} items -> ${s.raw.toLocaleString()} B raw, ${s.gz.toLocaleString()} B gzip`);
  }
  console.log(`    TOTAL today:          ${totalTodayRaw.toLocaleString()} B raw, ${totalTodayGz.toLocaleString()} B gzip`);
  console.log(`  history (48h actual):   ${hist48Sz.raw.toLocaleString()} B raw, ${hist48Sz.gz.toLocaleString()} B gzip (${hoursFilled}h)`);
  console.log(`  history (720h / 1 mo):  ${hist720Sz.raw.toLocaleString()} B raw (~${est720Raw.toLocaleString()} scaled), ${hist720Sz.gz.toLocaleString()} B gzip`);
  console.log(`  daily (120 days):       ${dailySz.raw.toLocaleString()} B raw, ${dailySz.gz.toLocaleString()} B gzip`);
}
