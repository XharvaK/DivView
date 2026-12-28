import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { initializeApp, getApps, deleteApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { ANCHOR_IDS, type RawHourResponse, type RawMarketRecord } from "../shared/types.ts";
import { checkStoredData } from "./check-data.ts";
import { ITEMS_OUT_PATH, LEAGUES, PHASE1_META_PATH, RAW_GGG_DIR } from "./config.ts";
import type { ItemMeta } from "./schema.ts";
import { acquireLock, processValidatedHour, readCollectorMeta, releaseLock, runCatchUp } from "./store.ts";

let testEnv: RulesTestEnvironment;
let adminDb: Firestore;
let itemsMeta: Record<string, ItemMeta>;

function makeSyntheticHour(
  hourId: number,
  league: string,
  divEx = 350,
  chaosEx = 18,
  divChaos = 19.5,
): RawHourResponse {
  const markets: RawMarketRecord[] = [
    {
      league,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.EXALTED]: 1000 * divEx },
    },
    {
      league,
      market_id: `${ANCHOR_IDS.CHAOS}|${ANCHOR_IDS.EXALTED}`,
      market_pair: [ANCHOR_IDS.CHAOS, ANCHOR_IDS.EXALTED],
      volume_traded: { [ANCHOR_IDS.CHAOS]: 10000, [ANCHOR_IDS.EXALTED]: 10000 * chaosEx },
    },
    {
      league,
      market_id: `${ANCHOR_IDS.DIVINE}|${ANCHOR_IDS.CHAOS}`,
      market_pair: [ANCHOR_IDS.DIVINE, ANCHOR_IDS.CHAOS],
      volume_traded: { [ANCHOR_IDS.DIVINE]: 1000, [ANCHOR_IDS.CHAOS]: 1000 * divChaos },
    },
    {
      league,
      market_id: `Metadata/Items/Currency/CurrencyFractureRare|${ANCHOR_IDS.DIVINE}`,
      market_pair: ["Metadata/Items/Currency/CurrencyFractureRare", ANCHOR_IDS.DIVINE],
      volume_traded: { "Metadata/Items/Currency/CurrencyFractureRare": 100, [ANCHOR_IDS.DIVINE]: 400 },
    },
  ];
  return { next_change_id: hourId + 3600, markets };
}

before(async () => {
  process.env["FIRESTORE_EMULATOR_HOST"] = process.env["FIRESTORE_EMULATOR_HOST"] ?? "127.0.0.1:8080";
  testEnv = await initializeTestEnvironment({
    projectId: "demo-divview",
    firestore: {
      rules: readFileSync("firestore.rules", "utf8"),
      host: "127.0.0.1",
      port: 8080,
    },
  });
  if (getApps().length === 0) {
    initializeApp({ projectId: "demo-divview" });
  }
  adminDb = getFirestore();
  itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<string, ItemMeta>;
});

beforeEach(async () => {
  await testEnv.clearFirestore();
});

after(async () => {
  await testEnv.cleanup();
  await Promise.all(getApps().map((app) => deleteApp(app)));
});

test("security rules: unauthenticated visitor can read public docs and cannot write anywhere", async () => {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "latest/conquerors-of-wraeclast"), { payload: "{}" });
    await setDoc(doc(db, "today/conquerors-of-wraeclast_currency"), { payload: "{}" });
    await setDoc(doc(db, "history/x"), { payload: "{}" });
    await setDoc(doc(db, "daily/x"), { payload: "{}" });
    await setDoc(doc(db, "meta/collector"), { lastFinishedHour: 1 });
    await setDoc(doc(db, "state_hours/x"), { payload: "[]" });
  });

  const visitorDb = testEnv.unauthenticatedContext().firestore();

  // Public reads succeed.
  await assertSucceeds(getDoc(doc(visitorDb, "latest/conquerors-of-wraeclast")));
  await assertSucceeds(getDoc(doc(visitorDb, "today/conquerors-of-wraeclast_currency")));
  await assertSucceeds(getDoc(doc(visitorDb, "history/x")));
  await assertSucceeds(getDoc(doc(visitorDb, "daily/x")));
  await assertSucceeds(getDoc(doc(visitorDb, "meta/collector")));

  // Internal state_hours is not readable by visitors.
  await assertFails(getDoc(doc(visitorDb, "state_hours/x")));

  // All visitor writes (create, update, delete) are denied.
  for (const p of [
    "latest/conquerors-of-wraeclast",
    "today/conquerors-of-wraeclast_currency",
    "history/x",
    "daily/x",
    "meta/collector",
    "state_hours/x",
    "other/doc",
  ]) {
    await assertFails(setDoc(doc(visitorDb, p), { hacked: true }));
    await assertFails(updateDoc(doc(visitorDb, p), { hacked: true }));
    await assertFails(deleteDoc(doc(visitorDb, p)));
  }
});

test("missed hours are caught up in chronological order", async () => {
  const h0 = 1798400400;
  const h1 = h0 + 3600;
  const h2 = h0 + 7200;
  await processValidatedHour(adminDb, h0, makeSyntheticHour(h0, LEAGUES[0], 340), {
    leagues: [LEAGUES[0]],
    itemsMeta,
    nowMs: 1000,
  });

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs: 2000,
    fetchHour: async (h) => {
      if (h === h1) return { status: 200, data: makeSyntheticHour(h1, LEAGUES[0], 345) };
      if (h === h2) return { status: 200, data: makeSyntheticHour(h2, LEAGUES[0], 350) };
      return { status: 404, data: null };
    },
  });

  assert.equal(summary.stoppedReason, "end_of_stream");
  assert.deepEqual(summary.processedHours, [h1, h2]);
  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.lastFinishedHour, h2);
  assert.equal(meta.lastError, null);
  const integrity = await checkStoredData(adminDb);
  assert.equal(integrity.ok, true);
  assert.equal(integrity.hoursChecked, 3);
});

test("processing the same hour twice is strictly idempotent", async () => {
  const h0 = 1798400400;
  const raw = makeSyntheticHour(h0, LEAGUES[0], 355);
  await processValidatedHour(adminDb, h0, raw, { leagues: [LEAGUES[0]], itemsMeta, nowMs: 1000 });
  const latest1 = (await adminDb.doc("latest/conquerors-of-wraeclast").get()).data()?.payload;
  const today1 = (await adminDb.doc("today/conquerors-of-wraeclast_currency").get()).data()?.payload;

  await processValidatedHour(adminDb, h0, raw, { leagues: [LEAGUES[0]], itemsMeta, nowMs: 1000 });
  const latest2 = (await adminDb.doc("latest/conquerors-of-wraeclast").get()).data()?.payload;
  const today2 = (await adminDb.doc("today/conquerors-of-wraeclast_currency").get()).data()?.payload;

  assert.equal(latest2, latest1);
  assert.equal(today2, today1);
});

test("404 running hour and next_change_id===id both end cleanly with no error", async () => {
  const h0 = 1798400400;
  const s1 = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    fetchHour: async () => ({ status: 404, data: null }),
  });
  assert.equal(s1.stoppedReason, "end_of_stream");
  assert.equal(s1.lastError, null);

  const s2 = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    fetchHour: async (h) => ({ status: 200, data: { next_change_id: h, markets: [] } }),
  });
  assert.equal(s2.stoppedReason, "end_of_stream");
  assert.equal(s2.lastError, null);
});

test("broken answer logs error and never overwrites good latest or advances cursor", async () => {
  const h0 = 1798400400;
  const h1 = h0 + 3600;
  await processValidatedHour(adminDb, h0, makeSyntheticHour(h0, LEAGUES[0], 350), {
    leagues: [LEAGUES[0]],
    itemsMeta,
    nowMs: 1000,
  });
  const goodLatest = (await adminDb.doc("latest/conquerors-of-wraeclast").get()).data()?.payload;

  for (const bad of [
    { next_change_id: h1 + 3600, markets: [] },
    "NOT_JSON",
    { next_change_id: h1 + 3600, markets: makeSyntheticHour(h1, "Unrelated League").markets },
  ]) {
    const s = await runCatchUp(adminDb, {
      leagues: [LEAGUES[0]],
      itemsMeta,
      startHourIfEmpty: h0,
      nowMs: 2000,
      fetchHour: async () => ({ status: 200, data: bad }),
    });
    assert.equal(s.stoppedReason, "broken_response");
    assert.ok(s.lastError !== null);
    const meta = await readCollectorMeta(adminDb);
    assert.equal(meta.lastFinishedHour, h0);
    const currentLatest = (await adminDb.doc("latest/conquerors-of-wraeclast").get()).data()?.payload;
    assert.equal(currentLatest, goodLatest);
  }
});

test("concurrent lock blocks a second collector run from writing", async () => {
  const h0 = 1798400400;
  const locked = await acquireLock(adminDb, "owner-a", 60_000, 1000);
  assert.equal(locked, true);

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    owner: "owner-b",
    startHourIfEmpty: h0,
    nowMs: 2000,
    fetchHour: async () => {
      throw new Error("Should not fetch while locked");
    },
  });
  assert.equal(summary.skippedLocked, true);
  assert.equal(summary.stoppedReason, "locked");
  assert.deepEqual(summary.processedHours, []);
  await releaseLock(adminDb, "owner-a");
});

test("new league in settings immediately produces latest and today documents", async () => {
  const h0 = 1798400400;
  const newLeague = "Test New League";
  const res = await processValidatedHour(adminDb, h0, makeSyntheticHour(h0, newLeague, 200), {
    leagues: [newLeague],
    itemsMeta,
    nowMs: 1000,
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.leaguesWritten, [newLeague]);
  assert.equal((await adminDb.doc("latest/test-new-league").get()).exists, true);
  assert.equal((await adminDb.doc("today/test-new-league_currency").get()).exists, true);
});

test("30-hour outage catches up cleanly with real cached hours and passes integrity check", { timeout: 120_000 }, async () => {
  const metaFile = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as { latestHour: number };
  const startHour = metaFile.latestHour - 29 * 3600;
  const hourMap = new Map<number, RawHourResponse>();
  for (let i = 0; i < 30; i++) {
    const h = startHour + i * 3600;
    const raw = JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse;
    hourMap.set(h, raw);
  }

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: startHour,
    maxHoursPerRun: 35,
    fetchHour: async (h) => {
      const hit = hourMap.get(h);
      return hit ? { status: 200, data: hit } : { status: 404, data: null };
    },
  });

  assert.equal(summary.stoppedReason, "end_of_stream");
  assert.equal(summary.processedHours.length, 30);
  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.lastFinishedHour, metaFile.latestHour);
  assert.equal(meta.lastError, null);

  const report = await checkStoredData(adminDb);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.hoursChecked, 30);
  assert.deepEqual(report.duplicateHours, []);
  assert.deepEqual(report.missingHoursUnnoted, []);
  assert.deepEqual(report.zeroOrNegativePrices, []);
});
