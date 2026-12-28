import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RawHourResponse } from "../shared/types.ts";
import {
  ITEMS_OUT_PATH,
  LEAGUES,
  RAW_GGG_DIR,
  REPOE_BASE_ITEMS_URL,
  REPOE_RAW_PATH,
} from "./config.ts";
import { ensureParentDir, fetchCachedJson } from "./http.ts";

interface RePoeEntry {
  name?: string;
  item_class?: string;
  domain?: string;
}

export interface ItemMeta {
  name: string;
  itemClass: string;
}

async function collectObservedIds(): Promise<Set<string>> {
  const observed = new Set<string>();
  if (!existsSync(RAW_GGG_DIR)) return observed;

  const files = (await readdir(RAW_GGG_DIR)).filter((f) => f.endsWith(".json"));
  const leagueSet = new Set<string>(LEAGUES);

  for (const file of files) {
    const raw = JSON.parse(
      await readFile(path.join(RAW_GGG_DIR, file), "utf8"),
    ) as RawHourResponse;
    for (const m of raw.markets) {
      if (!leagueSet.has(m.league)) continue;
      observed.add(m.market_pair[0]);
      observed.add(m.market_pair[1]);
    }
  }
  return observed;
}

async function main(): Promise<void> {
  const { data: repoe, fromCache } = await fetchCachedJson<Record<string, RePoeEntry>>(
    REPOE_BASE_ITEMS_URL,
    REPOE_RAW_PATH,
  );
  if (!repoe) {
    throw new Error("RePoE base_items.min.json returned empty");
  }
  console.log(
    `Loaded RePoE base_items (${Object.keys(repoe).length} keys, fromCache=${fromCache})`,
  );

  const observedIds = await collectObservedIds();
  const fullMap: Record<string, ItemMeta> = {};
  for (const [id, entry] of Object.entries(repoe)) {
    if (typeof entry.name === "string" && entry.name.trim().length > 0) {
      fullMap[id] = {
        name: entry.name.trim(),
        itemClass: typeof entry.item_class === "string" ? entry.item_class : "",
      };
    }
  }

  let outMap = fullMap;
  const fullJson = JSON.stringify(fullMap);
  const fullBytes = Buffer.byteLength(fullJson, "utf8");

  if (fullBytes > 250_000 && observedIds.size > 0) {
    const relevantClasses = new Set<string>();
    for (const id of observedIds) {
      const entry = fullMap[id];
      if (entry && entry.itemClass) {
        relevantClasses.add(entry.itemClass);
      }
    }
    const trimmed: Record<string, ItemMeta> = {};
    for (const [id, meta] of Object.entries(fullMap)) {
      if (observedIds.has(id) || relevantClasses.has(meta.itemClass)) {
        trimmed[id] = meta;
      }
    }
    const trimmedBytes = Buffer.byteLength(JSON.stringify(trimmed), "utf8");
    console.log(
      `Full named map is ${fullBytes} B (>250 KB); trimming to observed IDs + their item_classes (${[...relevantClasses].sort().join(", ")}) -> ${trimmedBytes} B`,
    );
    outMap = trimmed;
  }

  // Sort keys for deterministic commits.
  const sortedOut: Record<string, ItemMeta> = {};
  for (const key of Object.keys(outMap).sort()) {
    sortedOut[key] = outMap[key]!;
  }

  const outJson = JSON.stringify(sortedOut, null, 2) + "\n";
  await ensureParentDir(ITEMS_OUT_PATH);
  await writeFile(ITEMS_OUT_PATH, outJson, "utf8");

  const compactBytes = Buffer.byteLength(JSON.stringify(sortedOut), "utf8");
  const missingObserved = [...observedIds].filter((id) => !sortedOut[id]).sort();
  console.log(
    `Wrote ${ITEMS_OUT_PATH}: ${Object.keys(sortedOut).length} items (${compactBytes} B compact, ${Buffer.byteLength(outJson, "utf8")} B pretty)`,
  );
  console.log(
    `Observed IDs in SC/HC raw files: ${observedIds.size}, missing from items.json: ${missingObserved.length}`,
  );
  if (missingObserved.length > 0) {
    console.log("Missing IDs:", missingObserved);
  }
}

await main();
