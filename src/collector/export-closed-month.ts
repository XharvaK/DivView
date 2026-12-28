import { writeFile } from "node:fs/promises";
import path from "node:path";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { ensureParentDir } from "./http.ts";
import {
  decodeDocPayload,
  itemDocSlug,
  leagueSlug,
  type HistoryMonthPayload,
} from "./schema.ts";

function previousUtcMonth(now = new Date()): string {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth(); // 0-indexed current month -> previous month is m (1-indexed)
  const prev = new Date(Date.UTC(y, m - 1, 1));
  return prev.toISOString().slice(0, 7);
}

async function main(): Promise<void> {
  const monthArg = process.argv.find((a) => /^\d{4}-\d{2}$/.test(a));
  const month = monthArg ?? previousUtcMonth();
  const currentMonth = new Date().toISOString().slice(0, 7);
  if (month >= currentMonth) {
    throw new Error(`Refusing to archive unclosed month ${month} (current UTC month is ${currentMonth}).`);
  }
  const outRoot = path.join("public", "history");

  if (getApps().length === 0) {
    initializeApp({
      projectId:
        process.env["FIREBASE_PROJECT_ID"] ??
        process.env["GCLOUD_PROJECT"] ??
        "demo-divview",
    });
  }
  const db = getFirestore();
  const snaps = await db.collection("history").where("month", "==", month).get();
  if (snaps.empty) {
    console.log(`No history documents found for month ${month}.`);
    return;
  }

  const manifest: Record<string, string[]> = {};
  let written = 0;
  for (const doc of snaps.docs) {
    const payload = decodeDocPayload<HistoryMonthPayload>(
      doc.data() as Record<string, unknown>,
    );
    if (!payload) continue;
    const lSlug = leagueSlug(payload.league);
    const iSlug = itemDocSlug(payload.itemId);
    const rel = path.join(lSlug, month, `${iSlug}.json`);
    const outPath = path.join(outRoot, rel);
    await ensureParentDir(outPath);
    await writeFile(outPath, JSON.stringify(payload), "utf8");
    const list = manifest[lSlug] ?? [];
    list.push(iSlug);
    manifest[lSlug] = list;
    written++;
  }

  for (const [lSlug, items] of Object.entries(manifest)) {
    items.sort();
    const mPath = path.join(outRoot, lSlug, month, "manifest.json");
    await ensureParentDir(mPath);
    await writeFile(
      mPath,
      JSON.stringify({ month, league: lSlug, items }) + "\n",
      "utf8",
    );
  }
  console.log(`Exported ${written} history files for ${month} to ${outRoot}`);
}

await main();
