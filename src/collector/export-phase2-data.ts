import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { computeLeagueSeries, getTrustThresholds } from "../shared/pricing.ts";
import { ANCHOR_IDS, type AnchorId, type RawHourResponse } from "../shared/types.ts";
import { ITEMS_OUT_PATH, LEAGUES, PHASE1_META_PATH, RAW_GGG_DIR } from "./config.ts";
import { ensureParentDir } from "./http.ts";

interface ItemMeta {
  name: string;
  itemClass: string;
}

const ANCHOR_SET = new Set<string>([ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED, ANCHOR_IDS.CHAOS]);

function shortAnchor(id: AnchorId): "div" | "chaos" | "ex" {
  if (id === ANCHOR_IDS.DIVINE) return "div";
  if (id === ANCHOR_IDS.CHAOS) return "chaos";
  return "ex";
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function pct(curr: number | null | undefined, prev: number | null | undefined): number | null {
  if (curr == null || prev == null || prev <= 0 || !Number.isFinite(curr) || !Number.isFinite(prev)) {
    return null;
  }
  return ((curr / prev) - 1) * 100;
}

function convertToEx(
  val: number | null,
  anchorId: AnchorId,
  divInEx: number | null,
  chaosInEx: number | null,
): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (anchorId === ANCHOR_IDS.EXALTED) return val;
  if (anchorId === ANCHOR_IDS.DIVINE) return divInEx !== null ? val * divInEx : null;
  return chaosInEx !== null ? val * chaosInEx : null;
}

function convertToDiv(
  val: number | null,
  anchorId: AnchorId,
  divInEx: number | null,
  divInChaos: number | null,
): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (anchorId === ANCHOR_IDS.DIVINE) return val;
  if (anchorId === ANCHOR_IDS.EXALTED) return divInEx !== null ? val / divInEx : null;
  return divInChaos !== null ? val / divInChaos : null;
}

function convertToChaos(
  val: number | null,
  anchorId: AnchorId,
  divInChaos: number | null,
  chaosInEx: number | null,
): number | null {
  if (val === null || !Number.isFinite(val)) return null;
  if (anchorId === ANCHOR_IDS.CHAOS) return val;
  if (anchorId === ANCHOR_IDS.DIVINE) return divInChaos !== null ? val * divInChaos : null;
  return chaosInEx !== null ? val / chaosInEx : null;
}

async function main(): Promise<void> {
  const league = LEAGUES[0];
  const meta = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as {
    startHour48: number;
    latestHour: number;
  };
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;

  const rawHours: Array<{ hourId: number; markets: RawHourResponse["markets"] }> = [];
  for (let h = meta.startHour48; h <= meta.latestHour; h += 3600) {
    const raw = JSON.parse(
      await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8"),
    ) as RawHourResponse;
    rawHours.push({ hourId: h, markets: raw.markets });
  }

  const th = getTrustThresholds(league);
  const snaps = computeLeagueSeries(rawHours, league, th);
  const latest = snaps[snaps.length - 1]!;
  const prev1h = snaps[snaps.length - 2]!;
  const prev24h = snaps[snaps.length - 25]!;
  const first = snaps[0]!;

  // Resolve active IDs by name (handles duplicate display names cleanly).
  const activeIds = new Set<string>();
  for (const s of snaps) {
    for (const id of Object.keys(s.items)) activeIds.add(id);
    for (const id of Object.keys(s.gaps)) activeIds.add(id);
  }
  const idByName = new Map<string, string>();
  const grouped = new Map<string, string[]>();
  for (const [id, m] of Object.entries(itemsMeta)) {
    const list = grouped.get(m.name) ?? [];
    list.push(id);
    grouped.set(m.name, list);
  }
  for (const [name, ids] of grouped) {
    idByName.set(name, ids.find((id) => activeIds.has(id)) ?? ids[0]!);
  }

  // Compute solid-at-both-ends 24h movers across all non-anchor items.
  const allMovers: Array<{
    id: string;
    slug: string;
    name: string;
    itemClass: string;
    change24h: number;
    priceEx: number;
    priceDiv: number | null;
    priceChaos: number | null;
    volDiv: number;
    sourceAnchor: "div" | "chaos" | "ex";
  }> = [];

  for (const [id, curr] of Object.entries(latest.items)) {
    if (ANCHOR_SET.has(id) || curr.trust !== "solid" || curr.isUnusual) continue;
    const old = prev24h.items[id];
    if (!old || old.trust !== "solid" || old.isUnusual) continue;
    const change = pct(curr.priceInExalted, old.priceInExalted);
    if (change === null || curr.priceInExalted === null || curr.volumeInDivine === null) continue;
    const info = itemsMeta[id];
    if (!info) continue;
    allMovers.push({
      id,
      slug: slugify(info.name),
      name: info.name,
      itemClass: info.itemClass,
      change24h: Number(change.toFixed(2)),
      priceEx: Number(curr.priceInExalted.toPrecision(6)),
      priceDiv: curr.priceInDivine !== null ? Number(curr.priceInDivine.toPrecision(6)) : null,
      priceChaos: curr.priceInChaos !== null ? Number(curr.priceInChaos.toPrecision(6)) : null,
      volDiv: Number(curr.volumeInDivine.toFixed(1)),
      sourceAnchor: shortAnchor(curr.sourceAnchor),
    });
  }

  const risers = [...allMovers].sort((a, b) => b.change24h - a.change24h).slice(0, 5);
  const fallers = [...allMovers].sort((a, b) => a.change24h - b.change24h).slice(0, 5);

  const wantedNames = [
    // Flagship & liquid orbs
    "Mirror of Kalandra",
    "Hinekora's Lock",
    "Fracturing Orb",
    "Perfect Chaos Orb",
    "Perfect Exalted Orb",
    "Orb of Extraction",
    "Orb of Annulment",
    "Perfect Jeweller's Orb",
    "Greater Chaos Orb",
    "Orb of Chance",
    "Vaal Orb",
    "Greater Exalted Orb",
    "Gemcutter's Prism",
    "Orb of Alchemy",
    "Perfect Regal Orb",
    "Perfect Orb of Augmentation",
    "Perfect Orb of Transmutation",
    "Armourer's Scrap",
    "Blacksmith's Whetstone",
    "Glassblower's Bauble",
    "Regal Orb",
    "Arcanist's Etcher",
    "Artificer's Orb",
    "Greater Jeweller's Orb",
    "Orb of Augmentation",
    "Orb of Transmutation",
    // Thin items (incl. benchmark test cases)
    "Rune of Reach",
    "Omen of the Sovereign",
    "Ancient Liquid Disgust",
    "Lesser Jeweller's Orb",
    "Chance Shard",
    "Artificer's Shard",
    "Scroll of Wisdom",
    // Real gap items at 15:00Z
    "Lesser Essence of Seeking",
    "Omen of Chaotic Rarity",
    "Ire of Aldur",
  ];

  const featuredNames = [
    "Fracturing Orb",
    "Perfect Chaos Orb",
    "Orb of Annulment",
    "Greater Chaos Orb",
    "Lesser Essence of Seeking",
    "Ancient Liquid Disgust",
  ];

  const rowIdSet = new Set<string>();
  for (const name of [...wantedNames, ...featuredNames]) {
    const id = idByName.get(name);
    if (id) rowIdSet.add(id);
  }
  for (const m of [...risers, ...fallers]) {
    rowIdSet.add(m.id);
  }

  const featuredIdSet = new Set<string>(
    featuredNames.map((n) => idByName.get(n)).filter((x): x is string => x !== undefined),
  );

  function buildRow(id: string) {
    const info = itemsMeta[id];
    const name = info?.name ?? id;
    const itemClass = info?.itemClass ?? "";
    const curr = latest.items[id];
    const gap = latest.gaps[id];
    const p1 = prev1h.items[id];
    const p24 = prev24h.items[id];
    const p48 = first.items[id];

    const sparkEx = snaps.map((s) => {
      const it = s.items[id];
      return it && it.priceInExalted !== null ? Number(it.priceInExalted.toPrecision(5)) : null;
    });
    const sparkDiv = snaps.map((s) => {
      const it = s.items[id];
      return it && it.priceInDivine !== null ? Number(it.priceInDivine.toPrecision(5)) : null;
    });
    const sparkChaos = snaps.map((s) => {
      const it = s.items[id];
      return it && it.priceInChaos !== null ? Number(it.priceInChaos.toPrecision(5)) : null;
    });

    if (curr) {
      return {
        id,
        slug: slugify(name),
        name,
        itemClass,
        isFeatured: featuredIdSet.has(id),
        status: "traded" as const,
        trust: curr.trust,
        priceEx: curr.priceInExalted !== null ? Number(curr.priceInExalted.toPrecision(6)) : null,
        priceDiv: curr.priceInDivine !== null ? Number(curr.priceInDivine.toPrecision(6)) : null,
        priceChaos: curr.priceInChaos !== null ? Number(curr.priceInChaos.toPrecision(6)) : null,
        change1h: pct(curr.priceInExalted, p1?.priceInExalted) !== null ? Number(pct(curr.priceInExalted, p1?.priceInExalted)!.toFixed(2)) : null,
        change24h: pct(curr.priceInExalted, p24?.priceInExalted) !== null ? Number(pct(curr.priceInExalted, p24?.priceInExalted)!.toFixed(2)) : null,
        change48h: pct(curr.priceInExalted, p48?.priceInExalted) !== null ? Number(pct(curr.priceInExalted, p48?.priceInExalted)!.toFixed(2)) : null,
        volDiv: curr.volumeInDivine !== null ? Number(curr.volumeInDivine.toFixed(2)) : null,
        volEx: curr.volumeInExalted !== null ? Math.round(curr.volumeInExalted) : null,
        units: curr.itemVolume,
        sourceAnchor: shortAnchor(curr.sourceAnchor),
        anchorChanged: curr.anchorChanged,
        anchorHours24h: curr.anchorHours24h,
        anchorVolume24hDiv: curr.anchorVolume24hDiv !== null ? Number(curr.anchorVolume24hDiv.toFixed(1)) : null,
        median24hEx: curr.median24hEx !== null ? Number(curr.median24hEx.toPrecision(6)) : null,
        isUnusual: curr.isUnusual,
        gapAgeHours: null as number | null,
        altTradesCount: curr.altMarkets.length,
        lastKnownPriceEx: null as number | null,
        lastKnownPriceDiv: null as number | null,
        lastKnownPriceChaos: null as number | null,
        sparkEx,
        sparkDiv,
        sparkChaos,
      };
    }

    if (gap) {
      return {
        id,
        slug: slugify(name),
        name,
        itemClass,
        isFeatured: featuredIdSet.has(id),
        status: "gap" as const,
        trust: "no_trade" as const,
        priceEx: null,
        priceDiv: null,
        priceChaos: null,
        change1h: null,
        change24h: null,
        change48h: null,
        volDiv: 0,
        volEx: 0,
        units: 0,
        sourceAnchor: shortAnchor(gap.selectedAnchor),
        anchorChanged: gap.anchorChanged,
        anchorHours24h: gap.anchorHours24h,
        anchorVolume24hDiv: Number(gap.anchorVolume24hDiv.toFixed(1)),
        median24hEx: null as number | null,
        isUnusual: false,
        gapAgeHours: gap.lastKnown?.ageHours ?? null,
        altTradesCount: gap.altMarkets.length,
        lastKnownPriceEx: gap.lastKnown?.priceInExalted != null ? Number(gap.lastKnown.priceInExalted.toPrecision(6)) : null,
        lastKnownPriceDiv: gap.lastKnown?.priceInDivine != null ? Number(gap.lastKnown.priceInDivine.toPrecision(6)) : null,
        lastKnownPriceChaos: gap.lastKnown?.priceInChaos != null ? Number(gap.lastKnown.priceInChaos.toPrecision(6)) : null,
        sparkEx,
        sparkDiv,
        sparkChaos,
      };
    }

    return null;
  }

  const rows = [...rowIdSet]
    .map(buildRow)
    .filter((r): r is NonNullable<ReturnType<typeof buildRow>> => r !== null)
    .sort((a, b) => (b.volDiv ?? 0) - (a.volDiv ?? 0));

  const featuredItems = featuredNames
    .map((name) => idByName.get(name))
    .filter((id): id is string => id !== undefined)
    .map((id) => {
      const info = itemsMeta[id]!;
      const series = snaps.map((s) => {
        const dEx = s.anchors.divineInExalted?.priceInAnchor ?? null;
        const cEx = s.anchors.chaosInExalted?.priceInAnchor ?? null;
        const dC = s.anchors.divineInChaos?.priceInAnchor ?? null;
        const it = s.items[id];
        const gap = s.gaps[id];
        if (it) {
          return {
            hourId: s.hourId,
            priceEx: it.priceInExalted !== null ? Number(it.priceInExalted.toPrecision(6)) : null,
            priceDiv: it.priceInDivine !== null ? Number(it.priceInDivine.toPrecision(6)) : null,
            priceChaos: it.priceInChaos !== null ? Number(it.priceInChaos.toPrecision(6)) : null,
            minEx: convertToEx(it.minInSourceAnchor, it.sourceAnchor, dEx, cEx) !== null ? Number(convertToEx(it.minInSourceAnchor, it.sourceAnchor, dEx, cEx)!.toPrecision(5)) : null,
            maxEx: convertToEx(it.maxInSourceAnchor, it.sourceAnchor, dEx, cEx) !== null ? Number(convertToEx(it.maxInSourceAnchor, it.sourceAnchor, dEx, cEx)!.toPrecision(5)) : null,
            minDiv: convertToDiv(it.minInSourceAnchor, it.sourceAnchor, dEx, dC) !== null ? Number(convertToDiv(it.minInSourceAnchor, it.sourceAnchor, dEx, dC)!.toPrecision(5)) : null,
            maxDiv: convertToDiv(it.maxInSourceAnchor, it.sourceAnchor, dEx, dC) !== null ? Number(convertToDiv(it.maxInSourceAnchor, it.sourceAnchor, dEx, dC)!.toPrecision(5)) : null,
            minChaos: convertToChaos(it.minInSourceAnchor, it.sourceAnchor, dC, cEx) !== null ? Number(convertToChaos(it.minInSourceAnchor, it.sourceAnchor, dC, cEx)!.toPrecision(5)) : null,
            maxChaos: convertToChaos(it.maxInSourceAnchor, it.sourceAnchor, dC, cEx) !== null ? Number(convertToChaos(it.maxInSourceAnchor, it.sourceAnchor, dC, cEx)!.toPrecision(5)) : null,
            volDiv: it.volumeInDivine !== null ? Number(it.volumeInDivine.toFixed(2)) : null,
            units: it.itemVolume,
            sourceAnchor: shortAnchor(it.sourceAnchor),
            anchorChanged: it.anchorChanged,
            previousAnchor: it.previousAnchor ? shortAnchor(it.previousAnchor) : null,
            trust: it.trust,
            isUnusual: it.isUnusual,
            median24hEx: it.median24hEx !== null ? Number(it.median24hEx.toPrecision(5)) : null,
            isGap: false,
            altCount: it.altMarkets.length,
          };
        }
        return {
          hourId: s.hourId,
          priceEx: null,
          priceDiv: null,
          priceChaos: null,
          minEx: null,
          maxEx: null,
          minDiv: null,
          maxDiv: null,
          minChaos: null,
          maxChaos: null,
          volDiv: null,
          units: 0,
          sourceAnchor: gap ? shortAnchor(gap.selectedAnchor) : null,
          anchorChanged: gap?.anchorChanged ?? false,
          previousAnchor: gap?.previousAnchor ? shortAnchor(gap.previousAnchor) : null,
          trust: "no_trade" as const,
          isUnusual: false,
          median24hEx: null,
          isGap: true,
          altCount: gap?.altMarkets.length ?? 0,
        };
      });

      return {
        id,
        slug: slugify(info.name),
        name: info.name,
        itemClass: info.itemClass,
        series,
      };
    });

  const latestDivEx = latest.anchors.divineInExalted!.priceInAnchor;
  const latestDivC = latest.anchors.divineInChaos!.priceInAnchor;
  const latestCEx = latest.anchors.chaosInExalted!.priceInAnchor;

  const solidNonAnchor = Object.entries(latest.items).filter(
    ([id, it]) => !ANCHOR_SET.has(id) && it.trust === "solid",
  ).length;
  const thinNonAnchor = Object.entries(latest.items).filter(
    ([id, it]) => !ANCHOR_SET.has(id) && it.trust === "thin",
  ).length;
  const gapsWithAlt = Object.values(latest.gaps).filter((g) => g.altMarkets.length > 0).length;

  const payload = {
    meta: {
      league,
      startHour: meta.startHour48,
      latestHour: meta.latestHour,
      hours: snaps.map((s) => s.hourId),
      solidThresholdDiv: th.solidMinVolDiv ?? 25,
      solidCount: solidNonAnchor,
      thinCount: thinNonAnchor,
      gapCount: Object.keys(latest.gaps).length,
      gapsWithAltCount: gapsWithAlt,
      totalPriced: Object.keys(latest.items).length - 3,
      triangleGapPct: latest.anchors.triangleGapPct !== null ? Number(latest.anchors.triangleGapPct.toFixed(2)) : null,
    },
    anchors: {
      divineInExalted: {
        value: Number(latestDivEx.toFixed(2)),
        change24h: Number(pct(latestDivEx, prev24h.anchors.divineInExalted?.priceInAnchor)!.toFixed(2)),
        volDiv: latest.anchors.divineInExalted!.itemVolume,
        series: snaps.map((s) => Number(s.anchors.divineInExalted!.priceInAnchor.toFixed(2))),
      },
      divineInChaos: {
        value: Number(latestDivC.toFixed(2)),
        change24h: Number(pct(latestDivC, prev24h.anchors.divineInChaos?.priceInAnchor)!.toFixed(2)),
        volDiv: latest.anchors.divineInChaos!.itemVolume,
        series: snaps.map((s) => Number(s.anchors.divineInChaos!.priceInAnchor.toFixed(2))),
      },
      chaosInExalted: {
        value: Number(latestCEx.toFixed(2)),
        change24h: Number(pct(latestCEx, prev24h.anchors.chaosInExalted?.priceInAnchor)!.toFixed(2)),
        volDiv: Number(latest.anchors.chaosInExalted!.volumeInDivine!.toFixed(0)),
        series: snaps.map((s) => Number(s.anchors.chaosInExalted!.priceInAnchor.toFixed(2))),
      },
    },
    movers: { risers, fallers },
    rows,
    featuredItems,
  };

  const outPath = "designs/real-data.js";
  await ensureParentDir(outPath);
  const content = `// Generated from real GGG Currency Exchange hours (${new Date(meta.startHour48 * 1000).toISOString()} to ${new Date(meta.latestHour * 1000).toISOString()}).\nwindow.DIVVIEW_DATA = ${JSON.stringify(payload)};\n`;
  await writeFile(outPath, content, "utf8");
  console.log(
    `Wrote ${outPath}: ${Buffer.byteLength(content, "utf8")} B, ${rows.length} rows, ${featuredItems.length} featured items, risers=${risers.length}, fallers=${fallers.length}`,
  );
  console.log("Risers:", risers.map((r) => `${r.name} (+${r.change24h}%)`).join(", "));
  console.log("Fallers:", fallers.map((r) => `${r.name} (${r.change24h}%)`).join(", "));
}

await main();
