import { readFile } from "node:fs/promises";
import path from "node:path";
import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { ITEMS_OUT_PATH, LEAGUES, PHASE1_META_PATH, RAW_GGG_DIR } from "./config.ts";
import type { RawHourResponse } from "../shared/types.ts";
import { utcDay, type ItemMeta } from "./schema.ts";
import { createIoCounter, flushCompletedDay, runCatchUp } from "./store.ts";

async function main(): Promise<void> {
  process.env["FIRESTORE_EMULATOR_HOST"] = process.env["FIRESTORE_EMULATOR_HOST"] ?? "127.0.0.1:8080";
  if (getApps().length === 0) {
    initializeApp({ projectId: "demo-divview" });
  }
  const db = getFirestore();
  const meta = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as {
    startHour48: number;
    latestHour: number;
  };
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;

  const hourMap = new Map<number, RawHourResponse>();
  for (let h = meta.startHour48; h <= meta.latestHour; h += 3600) {
    hourMap.set(h, JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse);
  }

  const io = createIoCounter();
  const summary = await runCatchUp(db, {
    leagues: LEAGUES,
    itemsMeta,
    startHourIfEmpty: meta.startHour48,
    maxHoursPerRun: 50,
    nowMs: (meta.latestHour + 3600) * 1000,
    io,
    fetchHour: async (h) => {
      const hit = hourMap.get(h);
      return hit ? { status: 200, data: hit } : { status: 404, data: null };
    },
  });

  // Also flush the running UTC day so item charts immediately have today's + prior days' history/daily in emulator!
  await flushCompletedDay(db, utcDay(meta.latestHour), LEAGUES, (meta.latestHour + 3600) * 1000, io);
  console.log("Seeded emulator:", {
    hours: summary.processedHours.length,
    flushedDays: summary.flushedDays,
    io,
  });
}

await main();
