import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { RawHourResponse } from "../shared/types.ts";
import { LEAGUES, RAW_GGG_DIR, REPOE_RAW_PATH, USER_AGENT } from "./config.ts";
import { ensureParentDir } from "./http.ts";

interface RePoeEntry {
  name?: string;
  visual_identity?: { dds_file?: string };
}

const ICONS_DIR = "public/icons";
const ICON_MAP_PATH = "data/icon-map.json";
const MAX_CONCURRENCY = 2;
const MAX_CONSECUTIVE_404 = 5;
const ICON_BASE_URL = "https://image.ggpk.exposed/poe2";

function isValidWebp(buf: Buffer): boolean {
  if (buf.length < 100) return false;
  return (
    buf.subarray(0, 4).toString("ascii") === "RIFF" &&
    buf.subarray(8, 12).toString("ascii") === "WEBP"
  );
}

function hashFilename(ddsPath: string): string {
  const hash = createHash("sha256").update(ddsPath).digest("hex").slice(0, 12);
  return `${hash}.webp`;
}

async function collectObservedIds(): Promise<Set<string>> {
  const observed = new Set<string>();
  const leagueSet = new Set<string>(LEAGUES);
  const files = (await readdir(RAW_GGG_DIR)).filter((f) => f.endsWith(".json"));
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
  await mkdir(ICONS_DIR, { recursive: true });
  for (const svg of ["mark.svg", "none.svg"]) {
    const src = path.join("designs/design-c/icons", svg);
    const dst = path.join(ICONS_DIR, svg);
    if (existsSync(src) && !existsSync(dst)) {
      await copyFile(src, dst);
    }
  }

  const repoe = JSON.parse(
    await readFile(REPOE_RAW_PATH, "utf8"),
  ) as Record<string, RePoeEntry>;
  const observedIds = await collectObservedIds();

  const ddsToItems = new Map<string, string[]>();
  const missingDds: string[] = [];
  for (const id of [...observedIds].sort()) {
    const dds = repoe[id]?.visual_identity?.dds_file;
    if (!dds) {
      missingDds.push(id);
      continue;
    }
    const list = ddsToItems.get(dds) ?? [];
    list.push(id);
    ddsToItems.set(dds, list);
  }

  const uniquePaths = [...ddsToItems.keys()].sort();
  console.log(
    `Observed SC+HC items: ${observedIds.size}, with dds_file: ${observedIds.size - missingDds.length}, missing dds_file: ${missingDds.length}, unique dds paths: ${uniquePaths.length}`,
  );

  let skippedExisting = 0;
  let downloaded = 0;
  let failed404: string[] = [];
  let consecutive404 = 0;
  let abortReason: string | null = null;
  let cursor = 0;
  const verifiedFiles = new Map<string, string>(); // dds -> filename

  async function worker(): Promise<void> {
    while (!abortReason) {
      const idx = cursor++;
      if (idx >= uniquePaths.length) return;
      const ddsPath = uniquePaths[idx]!;
      const filename = hashFilename(ddsPath);
      const outPath = path.join(ICONS_DIR, filename);

      if (existsSync(outPath)) {
        const existing = await readFile(outPath);
        if (isValidWebp(existing)) {
          skippedExisting++;
          verifiedFiles.set(ddsPath, filename);
          continue;
        }
      }

      const encodedPath = ddsPath
        .split("/")
        .map((seg) => encodeURIComponent(seg))
        .join("/");
      const url = `${ICON_BASE_URL}/${encodedPath}?format=webp`;

      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "image/webp,image/*,*/*;q=0.8",
          },
        });
      } catch (err) {
        abortReason = `Network error on ${url}: ${err instanceof Error ? err.message : String(err)}`;
        return;
      }

      if (res.status === 404) {
        failed404.push(ddsPath);
        consecutive404++;
        console.warn(`404 (${consecutive404}/${MAX_CONSECUTIVE_404}): ${ddsPath}`);
        if (consecutive404 >= MAX_CONSECUTIVE_404) {
          abortReason = `Stopped after ${consecutive404} consecutive 404 responses`;
        }
        continue;
      }

      if (res.status === 429 || res.status >= 500 || !res.ok) {
        abortReason = `HTTP ${res.status} on ${url} — stopping immediately to avoid hammering server`;
        return;
      }

      const buf = Buffer.from(await res.arrayBuffer());
      if (!isValidWebp(buf)) {
        abortReason = `Invalid WebP payload (${buf.length} B) for ${url} — stopping`;
        return;
      }

      consecutive404 = 0;
      await writeFile(outPath, buf);
      downloaded++;
      verifiedFiles.set(ddsPath, filename);
      if ((downloaded + skippedExisting) % 50 === 0) {
        console.log(
          `Progress: ${downloaded} downloaded, ${skippedExisting} kept, ${failed404.length} missing (${idx + 1}/${uniquePaths.length})`,
        );
      }
    }
  }

  await Promise.all(
    Array.from({ length: MAX_CONCURRENCY }, () => worker()),
  );

  // Final verification pass over all saved WebP files.
  const iconFiles = (await readdir(ICONS_DIR)).filter((f) => f.endsWith(".webp"));
  let totalBytes = 0;
  let invalidCount = 0;
  for (const f of iconFiles) {
    const buf = await readFile(path.join(ICONS_DIR, f));
    if (!isValidWebp(buf)) {
      invalidCount++;
      console.error(`Invalid WebP file on disk: ${f}`);
    }
    totalBytes += buf.length;
  }

  // Write deterministic itemId -> filename map for all verified icons.
  const iconMap: Record<string, string> = {};
  for (const [ddsPath, ids] of ddsToItems) {
    const fn = verifiedFiles.get(ddsPath);
    if (!fn) continue;
    for (const id of ids) {
      iconMap[id] = fn;
    }
  }
  const sortedMap: Record<string, string> = {};
  for (const key of Object.keys(iconMap).sort()) {
    sortedMap[key] = iconMap[key]!;
  }
  await ensureParentDir(ICON_MAP_PATH);
  await writeFile(ICON_MAP_PATH, JSON.stringify(sortedMap, null, 2) + "\n", "utf8");

  console.log(
    `Done: downloaded=${downloaded}, kept=${skippedExisting}, missing404=${failed404.length}, missingDds=${missingDds.length}, mappedItems=${Object.keys(sortedMap).length}/${observedIds.size}`,
  );
  console.log(
    `WebP files on disk: ${iconFiles.length}, total=${totalBytes} B, avg=${iconFiles.length ? Math.round(totalBytes / iconFiles.length) : 0} B, invalid=${invalidCount}`,
  );
  if (failed404.length > 0) {
    console.log("Missing 404 dds paths:", failed404);
  }
  if (abortReason) {
    console.error(`ABORTED: ${abortReason}`);
    process.exitCode = 1;
  }
  if (invalidCount > 0) {
    process.exitCode = 1;
  }
}

await main();
