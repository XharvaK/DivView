import { readFile } from "node:fs/promises";
import { initializeApp, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { GGG_BASE_URL, ITEMS_OUT_PATH, LEAGUES } from "./config.ts";
import { fetchWithRetry } from "./http.ts";
import type { ItemMeta } from "./schema.ts";
import { createIoCounter, runCatchUp } from "./store.ts";

function initFirestore() {
  if (getApps().length === 0) {
    initializeApp({
      projectId: process.env["FIREBASE_PROJECT_ID"] ?? process.env["GCLOUD_PROJECT"] ?? "demo-divview",
    });
  }
  return getFirestore();
}

async function fetchHourFromGgg(hourId: number): Promise<{ status: number; data: unknown | null }> {
  const res = await fetchWithRetry(`${GGG_BASE_URL}/${hourId}`, { allow404: true });
  if (res.status === 404 || res.text === null) {
    return { status: 404, data: null };
  }
  try {
    return { status: res.status, data: JSON.parse(res.text) as unknown };
  } catch {
    return { status: 200, data: "INVALID_JSON" };
  }
}

async function main(): Promise<void> {
  const db = initFirestore();
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;
  const floorHour = Math.floor(Date.now() / 1000 / 3600) * 3600;
  const defaultStart = floorHour - 2 * 3600;

  const stateDayCacheDir = process.env["STATE_DAY_CACHE_DIR"] ?? ".cache/state-days";
  const io = createIoCounter();
  const summary = await runCatchUp(db, {
    leagues: LEAGUES,
    itemsMeta,
    fetchHour: fetchHourFromGgg,
    startHourIfEmpty: defaultStart,
    maxHoursPerRun: 48,
    stateDayCacheDir: stateDayCacheDir || undefined,
    io,
  });

  console.log(JSON.stringify({ ...summary, io }));
  if (summary.stoppedReason === "broken_response") {
    process.exitCode = 1;
  }
}

await main();
