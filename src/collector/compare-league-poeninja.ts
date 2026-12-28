import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeLeagueSeries, getTrustThresholds } from "../shared/pricing.ts";
import { type RawHourResponse, type RawMarketRecord } from "../shared/types.ts";
import { LEAGUES, POENINJA_BASE_URL, RAW_GGG_DIR, RAW_POENINJA_DIR } from "./config.ts";
import { fetchCachedJson } from "./http.ts";
import { filterLeagueMarkets, utcDay, validateHourResponse } from "./schema.ts";
import { keepDirectMarketsOnly } from "./store.ts";

interface NinjaPairPoint {
  timestamp: string;
  rate: number;
  volumePrimaryValue: number;
}

interface NinjaDetailsResponse {
  item: { id: string; name: string };
  pairs: Array<{ id: string; rate: number; volumePrimaryValue: number; history: NinjaPairPoint[] }>;
}

interface TargetItem {
  label: string;
  ninjaId: string;
  ninjaPair: "exalted" | "divine";
  internalId: string;
  mode: "divEx" | "chaosEx" | "itemDiv";
}

const TARGETS: readonly TargetItem[] = [
  {
    label: "Divine Orb (in Exalted)",
    ninjaId: "divine-orb",
    ninjaPair: "exalted",
    internalId: "Metadata/Items/Currency/CurrencyModValues",
    mode: "divEx",
  },
  {
    label: "Chaos Orb (in Exalted)",
    ninjaId: "chaos-orb",
    ninjaPair: "exalted",
    internalId: "Metadata/Items/Currency/CurrencyRerollRare",
    mode: "chaosEx",
  },
  {
    label: "Fracturing Orb (in Divine)",
    ninjaId: "fracturing-orb",
    ninjaPair: "divine",
    internalId: "Metadata/Items/Currency/CurrencyFractureRare",
    mode: "itemDiv",
  },
  {
    label: "Perfect Chaos Orb (in Divine)",
    ninjaId: "perfect-chaos-orb",
    ninjaPair: "divine",
    internalId: "Metadata/Items/Currency/CurrencyRerollRare3",
    mode: "itemDiv",
  },
  {
    label: "Hinekora's Lock (in Divine)",
    ninjaId: "hinekoras-lock",
    ninjaPair: "divine",
    internalId: "Metadata/Items/Currency/CurrencyHinekorasLock",
    mode: "itemDiv",
  },
];

function parseArgValue(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1]!;
}

async function main(): Promise<void> {
  const league = LEAGUES[0];
  const startHour = Number(parseArgValue("--start") ?? 1797022800);
  const { readdir } = await import("node:fs/promises");
  const files = (await readdir(RAW_GGG_DIR))
    .filter((f) => /^\d+\.json$/.test(f))
    .map((f) => Number(f.replace(".json", "")))
    .filter((h) => h >= startHour)
    .sort((a, b) => a - b);

  const input: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
  for (const h of files) {
    const raw = JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as unknown;
    const check = validateHourResponse(h, raw, [league]);
    if (!check.ok) continue;
    const markets = keepDirectMarketsOnly(filterLeagueMarkets(check.data.markets, league));
    if (markets.length > 0) input.push({ hourId: h, markets });
  }

  const series = computeLeagueSeries(input, league, getTrustThresholds(league));
  console.log(`Loaded ${series.length} SC hours (${utcDay(series[0]!.hourId)} .. ${utcDay(series[series.length - 1]!.hourId)})`);

  // Fetch poe.ninja details sequentially once and cache locally.
  const ninjaMap = new Map<string, NinjaDetailsResponse>();
  for (const t of TARGETS) {
    const url = `${POENINJA_BASE_URL}/exchange/current/details?league=${encodeURIComponent(league)}&type=Currency&id=${encodeURIComponent(t.ninjaId)}`;
    const cachePath = path.join(RAW_POENINJA_DIR, `details_${t.ninjaId}.json`);
    const metaPath = path.join(RAW_POENINJA_DIR, `details_${t.ninjaId}.meta.json`);
    const res = await fetchCachedJson<NinjaDetailsResponse>(url, cachePath, {
      saveMetaPath: metaPath,
      allow404: false,
    });
    if (!res.data) throw new Error(`Missing poe.ninja data for ${t.ninjaId}`);
    ninjaMap.set(t.ninjaId, res.data);
    if (!res.fromCache) {
      await new Promise((r) => setTimeout(r, 400));
    }
  }

  const lines: string[] = [
    "# Phase 5 Prep — Whole-League Comparison vs poe.ninja (5 Items)",
    "",
    `League: **${league}** (${series.length} cached hourly snapshots, \`${utcDay(series[0]!.hourId)}\` to \`${utcDay(series[series.length - 1]!.hourId)}\`).`,
    "",
    "Source: `https://poe.ninja/poe2/api/economy/exchange/current/details` (cached once per item under `data/raw/poeninja/details_*.json`).",
    "Note: poe.ninja publishes one point per UTC day (`T00:00:00Z`), whereas our UTC-day average averages our hourly anchor prices for that UTC day (direct `divEx`, `chaosEx`, or `priceInDivine`). Days with `|diff| > 5%` are flagged and explained.",
    "",
  ];

  let totalDays = 0;
  let totalOver5 = 0;

  for (const t of TARGETS) {
    const details = ninjaMap.get(t.ninjaId)!;
    const pairObj = details.pairs.find((p) => p.id === t.ninjaPair);
    lines.push(`## ${t.label}`);
    lines.push("");
    if (!pairObj) {
      lines.push(`Pair \`${t.ninjaPair}\` not found in poe.ninja response (available: ${details.pairs.map((p) => p.id).join(", ")}).`);
      lines.push("");
      continue;
    }

    // Group our hourly values by UTC day (also track first/last hour price for volatility diagnostics).
    const byDay = new Map<string, { vals: number[]; vols: number[]; min: number; max: number }>();
    for (const snap of series) {
      let v: number | null = null;
      let vol = 0;
      if (t.mode === "divEx") {
        v = snap.anchors.divineInExalted?.priceInAnchor ?? null;
        vol = snap.anchors.divineInExalted?.itemVolume ?? 0;
      } else if (t.mode === "chaosEx") {
        v = snap.anchors.chaosInExalted?.priceInAnchor ?? null;
        vol = snap.anchors.chaosInExalted?.volumeInDivine ?? 0;
      } else {
        const it = snap.items[t.internalId];
        v = it?.priceInDivine ?? null;
        vol = it?.volumeInDivine ?? 0;
      }
      if (v === null || !Number.isFinite(v) || v <= 0) continue;
      const d = utcDay(snap.hourId);
      const bucket = byDay.get(d) ?? { vals: [], vols: [], min: v, max: v };
      bucket.vals.push(v);
      bucket.vols.push(vol);
      bucket.min = Math.min(bucket.min, v);
      bucket.max = Math.max(bucket.max, v);
      byDay.set(d, bucket);
    }

    const over5Rows: string[] = [];
    let itemDays = 0;
    let itemOver5 = 0;

    lines.push("| UTC Day | Ours (mean) | Ours (end h) | poe.ninja | Diff (mean) | Diff (end h) | Hrs | Day spread | Note |");
    lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---|");

    const sortedNinja = [...pairObj.history].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    for (const pt of sortedNinja) {
      const day = pt.timestamp.slice(0, 10);
      const b = byDay.get(day);
      if (!b || b.vals.length === 0 || pt.rate <= 0) continue;
      const mean = b.vals.reduce((s, x) => s + x, 0) / b.vals.length;
      const endVal = b.vals[b.vals.length - 1]!;
      const diffMean = ((mean / pt.rate) - 1) * 100;
      const diffEnd = ((endVal / pt.rate) - 1) * 100;
      const spreadPct = ((b.max / b.min) - 1) * 100;
      itemDays++;
      totalDays++;
      const notes: string[] = [];
      if (Math.abs(diffMean) > 5) {
        itemOver5++;
        totalOver5++;
        if (b.vals.length < 24 && day === utcDay(series[0]!.hourId)) {
          notes.push("league start partial day");
        } else if (b.vals.length < 24 && day === utcDay(series[series.length - 1]!.hourId)) {
          notes.push("current incomplete day");
        } else if (Math.abs(diffEnd) <= 5) {
          notes.push("matches end-of-day snapshot (poe.ninja point is closer to day end/snapshot)");
        } else if (spreadPct > 20) {
          notes.push(`high intraday swing (${spreadPct.toFixed(0)}% range)`);
        } else {
          notes.push("pair/volume-weighting timing difference");
        }
        over5Rows.push(`${day}: mean diff ${diffMean >= 0 ? "+" : ""}${diffMean.toFixed(1)}% (end ${diffEnd >= 0 ? "+" : ""}${diffEnd.toFixed(1)}%) — ${notes.join(", ")}`);
      }

      const fmt = (n: number) => (n >= 100 ? n.toFixed(1) : n >= 10 ? n.toFixed(2) : n.toFixed(3));
      lines.push(
        `| ${day} | ${fmt(mean)} | ${fmt(endVal)} | ${fmt(pt.rate)} | ${diffMean >= 0 ? "+" : ""}${diffMean.toFixed(1)}% | ${diffEnd >= 0 ? "+" : ""}${diffEnd.toFixed(1)}% | ${b.vals.length} | ${spreadPct.toFixed(0)}% | ${notes.join("; ")} |`,
      );
    }

    lines.push("");
    lines.push(`Summary: **${itemOver5}/${itemDays}** days differ >5% on daily mean.`);
    if (over5Rows.length > 0) {
      lines.push("");
      lines.push("Days >5%:");
      for (const r of over5Rows) lines.push(`- ${r}`);
    }
    lines.push("");
  }

  lines.splice(
    6,
    0,
    `Overall: **${totalOver5}/${totalDays}** item-days differ by more than 5% between our UTC-day hourly mean and poe.ninja's daily rate.`,
    "",
  );

  const outPath = "docs/phase5-backfill-report.md";
  await writeFile(outPath, lines.join("\n"), "utf8");
  console.log(`Wrote ${outPath} (${totalOver5}/${totalDays} item-days >5%)`);
  void ({} as RawHourResponse);
}

await main();
