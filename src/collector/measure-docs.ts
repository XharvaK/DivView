import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { computeLeagueSeriesWithSeed, getTrustThresholds } from "../shared/pricing.ts";
import type { RawHourResponse } from "../shared/types.ts";
import { ITEMS_OUT_PATH, LEAGUES, RAW_GGG_DIR } from "./config.ts";
import {
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  encodeGz,
  filterLeagueMarkets,
  utcDay,
  type DailyItemPayload,
  type HistoryMonthPayload,
  type ItemCategory,
  type ItemMeta,
  type TodayCategoryPayload,
} from "./schema.ts";
import { buildDailyStatePayload, keepDirectMarketsOnly } from "./store.ts";

function sz(obj: unknown): { raw: number; gz: number } {
  const s = typeof obj === "string" ? obj : JSON.stringify(obj);
  const buf = Buffer.from(s, "utf8");
  return { raw: buf.length, gz: encodeGz(obj).length };
}

const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;
const files = readdirSync(RAW_GGG_DIR)
  .filter((f) => f.endsWith(".json"))
  .map((f) => Number(f.replace(".json", "")))
  .filter((h) => h >= 1797022800)
  .sort((a, b) => a - b);

const rawHours: Array<{ hourId: number; markets: RawHourResponse["markets"] }> = [];
for (const h of files) {
  const raw = JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse;
  if (!Array.isArray(raw.markets) || raw.markets.length === 0) continue;
  rawHours.push({ hourId: h, markets: raw.markets });
}

const TARGET_DAY = "2026-12-27";
const REGAL_ID = "Metadata/Items/Currency/CurrencyUpgradeMagicToRare";
const FRAC_ID = "Metadata/Items/Currency/CurrencyFractureRare";

for (const league of LEAGUES) {
  const filtered = rawHours
    .map((r) => ({ hourId: r.hourId, markets: keepDirectMarketsOnly(filterLeagueMarkets(r.markets, league)) }))
    .filter((r) => r.markets.length > 0);

  const { snapshots: series, state: endSeed } = computeLeagueSeriesWithSeed(
    filtered,
    league,
    getTrustThresholds(league),
  );
  const latestPayload = buildLatestPayload(series.slice(-48), itemsMeta);
  const latestSz = sz(latestPayload);

  const dayRaw = filtered.filter((r) => utcDay(r.hourId) === TARGET_DAY);
  const dayState = buildDailyStatePayload(TARGET_DAY, dayRaw);
  const dayStateSz = sz(dayState);
  const metaSz = sz({ curr: { hourId: series.at(-1)!.hourId, seed: endSeed }, prev: null });

  const daySnaps = series.filter((s) => utcDay(s.hourId) === TARGET_DAY);
  const byCat = new Map<ItemCategory, TodayCategoryPayload>();
  for (const s of daySnaps) {
    const ids = new Set([...Object.keys(s.items), ...Object.keys(s.gaps)]);
    for (const id of ids) {
      const t = buildHourTupleForItem(s, id);
      if (!t) continue;
      const cat = classifyCategory(id, itemsMeta[id]?.itemClass);
      const p = byCat.get(cat) ?? { dayUtc: TARGET_DAY, league, category: cat, items: {} };
      const m = p.items[id] ?? {};
      m[String(s.hourId)] = t;
      p.items[id] = m;
      byCat.set(cat, p);
    }
  }

  const buildHist720 = (itemId: string): { raw: number; gz: number } => {
    const hist: HistoryMonthPayload = { month: "2026-12", league, itemId, hours: {} };
    const startH = series[0]!.hourId;
    for (let i = 0; i < 720; i++) {
      const s = series[i % series.length]!;
      const t = buildHourTupleForItem(s, itemId);
      if (t) hist.hours[String(startH + i * 3600)] = t;
    }
    return sz(hist);
  };

  const buildHistActual = (itemId: string): { raw: number; gz: number } => {
    const hist: HistoryMonthPayload = { month: "2026-12", league, itemId, hours: {} };
    for (const s of series) {
      const t = buildHourTupleForItem(s, itemId);
      if (t) hist.hours[String(s.hourId)] = t;
    }
    return sz(hist);
  };

  const allIds = [...new Set(series.flatMap((s) => Object.keys(s.items)))].sort();
  const sampleIds = allIds.filter((_, idx) => idx % 10 === 0);
  const avgHist720Gz = Math.round(
    sampleIds.reduce((acc, id) => acc + buildHist720(id).gz, 0) / sampleIds.length,
  );

  const regalAct = buildHistActual(REGAL_ID);
  const regal720 = buildHist720(REGAL_ID);
  const fracAct = buildHistActual(FRAC_ID);

  const daily120: DailyItemPayload = { league, itemId: FRAC_ID, days: {} };
  const startH = series[0]!.hourId;
  for (let i = 0; i < 120; i++) {
    const d = new Date((startH + i * 86400) * 1000).toISOString().slice(0, 10);
    daily120.days[d] = [d, 1234.5, 4567.8, 3944, 24, 0];
  }
  const dailySz = sz(daily120);

  console.log(`\n=== Real doc sizes (FLAT_5SIG + daily state): ${league} (${series.length}h) ===`);
  console.log(`  latest/{slug}:              ${latestSz.raw.toLocaleString()} B raw -> ${latestSz.gz.toLocaleString()} B payloadGz (${latestPayload.items.length} items)`);
  console.log(`  state_hours day (24h):      ${dayStateSz.raw.toLocaleString()} B raw -> ${dayStateSz.gz.toLocaleString()} B payloadGz (${dayRaw.length}h)`);
  console.log(`  state_hours meta seed:      ${metaSz.raw.toLocaleString()} B raw -> ${metaSz.gz.toLocaleString()} B payloadGz`);
  let totalTodayRaw = 0;
  let totalTodayGz = 0;
  for (const [cat, p] of byCat) {
    const s = sz(p);
    totalTodayRaw += s.raw;
    totalTodayGz += s.gz;
    console.log(`    today/${cat.padEnd(10)} ${String(Object.keys(p.items).length).padStart(3)} items -> ${s.raw.toLocaleString()} B raw -> ${s.gz.toLocaleString()} B payloadGz`);
  }
  console.log(`    TOTAL today (${daySnaps.length}h):        ${totalTodayRaw.toLocaleString()} B raw -> ${totalTodayGz.toLocaleString()} B payloadGz`);
  console.log(`  history Regal (${series.length}h actual): ${regalAct.raw.toLocaleString()} B raw -> ${regalAct.gz.toLocaleString()} B payloadGz`);
  console.log(`  history Regal (720h / 1mo): ${regal720.raw.toLocaleString()} B raw -> ${regal720.gz.toLocaleString()} B payloadGz`);
  console.log(`  history Frac  (${series.length}h actual): ${fracAct.raw.toLocaleString()} B raw -> ${fracAct.gz.toLocaleString()} B payloadGz`);
  console.log(`  history avg   (720h / 1mo): ${avgHist720Gz.toLocaleString()} B payloadGz (n=${sampleIds.length} sample)`);
  console.log(`  daily (120 days):           ${dailySz.raw.toLocaleString()} B raw -> ${dailySz.gz.toLocaleString()} B payloadGz`);
  console.log(`  REST base64 latest:         ${Math.ceil((latestSz.gz * 4) / 3).toLocaleString()} B`);
}
