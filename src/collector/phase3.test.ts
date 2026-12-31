import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { deleteApp, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { deleteDoc, doc, getDoc, setDoc, updateDoc } from "firebase/firestore";
import { computeLeagueSeriesWithSeed, getTrustThresholds } from "../shared/pricing.ts";
import { ANCHOR_IDS, PAIR_DIV_CHAOS_ID, type RawHourResponse, type RawMarketRecord } from "../shared/types.ts";
import { checkStoredData } from "./check-data.ts";
import { ITEMS_OUT_PATH, LEAGUES, PHASE1_META_PATH, RAW_GGG_DIR } from "./config.ts";
import {
  buildHourTupleForItem,
  buildLatestPayload,
  classifyCategory,
  decodeDocPayload,
  encodeGz,
  filterLeagueMarkets,
  leagueSlug,
  utcDay,
  type HistoryMonthPayload,
  type ItemCategory,
  type ItemMeta,
  type LatestDocPayload,
  type TodayCategoryPayload,
} from "./schema.ts";
import { readStateDayCache } from "./state-day-cache.ts";
import {
  acquireLock,
  buildDailyStatePayload,
  createIoCounter,
  dayEndHourId,
  encodeStateMarkets,
  flushCompletedDay,
  keepDirectMarketsOnly,
  processValidatedHour,
  readCollectorMeta,
  releaseLock,
  retryDueGaps,
  runCatchUp,
  type StateMetaPayload,
} from "./store.ts";

let testEnv: RulesTestEnvironment;
let adminDb: Firestore;
let itemsMeta: Record<string, ItemMeta>;
let cached48: Map<number, RawHourResponse>;
let meta48: { startHour48: number; latestHour: number };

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
  meta48 = JSON.parse(await readFile(PHASE1_META_PATH, "utf8")) as { startHour48: number; latestHour: number };
  cached48 = new Map();
  for (let h = meta48.startHour48; h <= meta48.latestHour; h += 3600) {
    cached48.set(h, JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse);
  }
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
    await setDoc(doc(db, "latest/conquerors-of-wraeclast"), { payloadGz: "abc" });
    await setDoc(doc(db, "today/conquerors-of-wraeclast_currency"), { payloadGz: "abc" });
    await setDoc(doc(db, "history/x"), { payloadGz: "abc" });
    await setDoc(doc(db, "daily/x"), { payloadGz: "abc" });
    await setDoc(doc(db, "meta/collector"), { lastFinishedHour: 1 });
    await setDoc(doc(db, "state_hours/x"), { payloadGz: "abc" });
  });

  const visitorDb = testEnv.unauthenticatedContext().firestore();
  await assertSucceeds(getDoc(doc(visitorDb, "latest/conquerors-of-wraeclast")));
  await assertSucceeds(getDoc(doc(visitorDb, "today/conquerors-of-wraeclast_currency")));
  await assertSucceeds(getDoc(doc(visitorDb, "history/x")));
  await assertSucceeds(getDoc(doc(visitorDb, "daily/x")));
  await assertSucceeds(getDoc(doc(visitorDb, "meta/collector")));
  await assertFails(getDoc(doc(visitorDb, "state_hours/x")));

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

test("normal 24 hourly runs + UTC day change (SC + HC) stay under 5,000 writes and 10,000 reads", { timeout: 120_000 }, async () => {
  // Full UTC day 2026-12-27 (00:00..23:00) + 2026-12-28 00:00 (triggers rollover flush of 2026-12-27!).
  const day1Start = Date.UTC(2026, 11, 27, 0, 0, 0) / 1000;
  const io = createIoCounter();

  for (let i = 0; i <= 24; i++) {
    const h = day1Start + i * 3600;
    const summary = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: h,
      nowMs: (h + 3600 + 600) * 1000,
      io,
      skipGapRetries: true,
      fetchHour: async (req) => {
        if (req !== h) return { status: 404, data: null };
        return { status: 200, data: cached48.get(req) ?? null };
      },
    });
    assert.deepEqual(summary.processedHours, [h]);
    if (i < 24) {
      assert.deepEqual(summary.flushedDays, []);
    } else {
      assert.deepEqual(summary.flushedDays, ["2026-12-27"]);
    }
  }

  console.log(`24 hourly runs + UTC day rollover (SC+HC) IO: writes=${io.writes}, reads=${io.reads}, deletes=${io.deletes}`);
  assert.ok(io.writes < 5000, `Expected <5000 writes, got ${io.writes}`);
  assert.ok(io.reads < 10000, `Expected <10000 reads, got ${io.reads}`);

  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.lastFlushedDay, "2026-12-27");
  assert.equal(meta.lastFinishedHour, day1Start + 24 * 3600);

  const report = await checkStoredData(adminDb);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.hoursChecked, 25);
});

test("48-hour catch-up (SC + HC) crosses 2 UTC midnights cleanly and reports IO", { timeout: 120_000 }, async () => {
  const io = createIoCounter();
  const summary = await runCatchUp(adminDb, {
    leagues: LEAGUES,
    itemsMeta,
    startHourIfEmpty: meta48.startHour48,
    maxHoursPerRun: 50,
    nowMs: (meta48.latestHour + 3600 + 600) * 1000,
    io,
    skipGapRetries: true,
    fetchHour: async (h) => {
      const hit = cached48.get(h);
      return hit ? { status: 200, data: hit } : { status: 404, data: null };
    },
  });

  console.log(`48-hour catch-up (SC+HC) IO: writes=${io.writes}, reads=${io.reads}, deletes=${io.deletes}, flushedDays=${summary.flushedDays.join(",")}`);
  assert.equal(summary.processedHours.length, 48);
  assert.equal(summary.flushedDays.length, 2); // 2026-12-26 and 2026-12-27 flushed on rollovers.
  const report = await checkStoredData(adminDb);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.hoursChecked, 48);

  const latest = decodeDocPayload<LatestDocPayload>(
    (await adminDb.doc("latest/conquerors-of-wraeclast").get()).data(),
  );
  assert.ok(latest !== null, "Expected latest SC doc");
  assert.ok(latest.anchors.divEx.c24 !== null, "Expected 24h change on divEx anchor");
  assert.ok(latest.movers.up.length > 0, "Expected populated Rising movers");
  assert.ok(latest.movers.down.length > 0, "Expected populated Falling movers");
  assert.ok(latest.items.every((it) => it.s.length > 0), "Expected slug on every item");

  const list = (await adminDb.doc("latest/conquerors-of-wraeclast-prices").get()).data();
  assert.equal(list?.hourId, latest.hourId, "Expected the plain price list to be of the same hour");
  assert.ok(latest.items.every((it) => (list?.text as string).includes(`\n${it.n}|`)), "Expected every item in the plain price list");

  const todayCurr = decodeDocPayload<TodayCategoryPayload>(
    (await adminDb.doc("today/conquerors-of-wraeclast_currency").get()).data(),
  );
  assert.ok(todayCurr !== null && todayCurr.items[PAIR_DIV_CHAOS_ID] !== undefined, "Expected direct Div->Cha rate in today");
  const latestPairRate = todayCurr.items[PAIR_DIV_CHAOS_ID][String(latest.hourId)]?.[0] ?? null;
  assert.equal(latestPairRate, latest.anchors.divC.p);

  const histPair = decodeDocPayload<HistoryMonthPayload>(
    (await adminDb.doc("history/conquerors-of-wraeclast_Pair_DivineInChaos_2026-12").get()).data(),
  );
  assert.ok(histPair !== null && Object.keys(histPair.hours).length >= 24, "Expected direct Div->Cha rate in history");
});

test("halfway crash during daily flush recovers idempotently on next run", async () => {
  const day1H = Date.UTC(2026, 11, 27, 23, 0, 0) / 1000;
  const day2H = day1H + 3600;
  // Write day1 hour into today (not flushed yet).
  await processValidatedHour(adminDb, day1H, makeSyntheticHour(day1H, LEAGUES[0], 350), {
    leagues: [LEAGUES[0]],
    itemsMeta,
    nowMs: day1H * 1000,
  });
  // Simulate crash halfway: one history doc already exists, lastFlushedDay is still null.
  await flushCompletedDay(adminDb, "2026-12-27", [LEAGUES[0]], day1H * 1000);
  await adminDb.doc("meta/collector").set({ lastFlushedDay: null }, { merge: true });

  // Next hour on day2 must flush 2026-12-27 idempotently before overwriting today.
  const res = await processValidatedHour(adminDb, day2H, makeSyntheticHour(day2H, LEAGUES[0], 352), {
    leagues: [LEAGUES[0]],
    itemsMeta,
    nowMs: day2H * 1000,
  });
  assert.equal(res.flushedDay, "2026-12-27");
  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.lastFlushedDay, "2026-12-27");
  const report = await checkStoredData(adminDb);
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.hoursChecked, 2);
});

test("processing the same hour twice is strictly idempotent (gzip Bytes payload)", async () => {
  const h0 = Date.UTC(2026, 11, 27, 12, 0, 0) / 1000;
  const raw = makeSyntheticHour(h0, LEAGUES[0], 355);
  await processValidatedHour(adminDb, h0, raw, { leagues: [LEAGUES[0]], itemsMeta, nowMs: 1000 });
  const l1 = decodeDocPayload<LatestDocPayload>((await adminDb.doc("latest/conquerors-of-wraeclast").get()).data());
  const t1 = decodeDocPayload<TodayCategoryPayload>((await adminDb.doc("today/conquerors-of-wraeclast_currency").get()).data());

  await processValidatedHour(adminDb, h0, raw, { leagues: [LEAGUES[0]], itemsMeta, nowMs: 1000 });
  const l2 = decodeDocPayload<LatestDocPayload>((await adminDb.doc("latest/conquerors-of-wraeclast").get()).data());
  const t2 = decodeDocPayload<TodayCategoryPayload>((await adminDb.doc("today/conquerors-of-wraeclast_currency").get()).data());

  assert.deepEqual(l2, l1);
  assert.deepEqual(t2, t1);
  assert.equal(Buffer.isBuffer((await adminDb.doc("latest/conquerors-of-wraeclast").get()).data()?.payloadGz), true);
  // Ensure no row sparklines in latest payload.
  assert.equal("spk" in (l1?.items[0] ?? {}), false);
});

test("history tuple preserves all extended market slots for monthly archive export", async () => {
  const h0 = Date.UTC(2026, 11, 27, 12, 0, 0) / 1000;
  const raw = makeSyntheticHour(h0, LEAGUES[0], 355);
  const itemId = "Metadata/Items/Currency/CurrencyFractureRare";
  raw.markets.push({
    league: LEAGUES[0],
    market_id: `${itemId}|${ANCHOR_IDS.CHAOS}`,
    market_pair: [itemId, ANCHOR_IDS.CHAOS],
    volume_traded: { [itemId]: 20, [ANCHOR_IDS.CHAOS]: 4000 },
  });
  await processValidatedHour(adminDb, h0, raw, { leagues: [LEAGUES[0]], itemsMeta, nowMs: 1000 });
  await flushCompletedDay(adminDb, "2026-12-27", [LEAGUES[0]], 2000);
  const histDoc = await adminDb.doc("history/conquerors-of-wraeclast_Metadata_Items_Currency_CurrencyFractureRare_2026-12").get();
  const decoded = decodeDocPayload<HistoryMonthPayload>(histDoc.data());
  assert.ok(decoded !== null);
  const tuple = decoded.hours[String(h0)]!;
  assert.ok((tuple[5] & 32) !== 0, "Expected FLAG_MULTI_MARKET bit preserved");
  assert.equal(tuple[6], 4); // Divine direct price = 400/100
  assert.equal(tuple[8], 200); // Chaos direct price = 4000/20
});

test("missing hour (404) >6h late with later finished hour records gap and continues", async () => {
  const h0 = Date.UTC(2026, 11, 27, 0, 0, 0) / 1000;
  const h1 = h0 + 3600; // 404 (>6h late)
  const h2 = h0 + 7200; // valid
  const nowMs = (h1 + 10 * 3600) * 1000;

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs,
    fetchHour: async (h) => {
      if (h === h0) return { status: 200, data: makeSyntheticHour(h0, LEAGUES[0], 340) };
      if (h === h1) return { status: 404, data: null };
      if (h === h2) return { status: 200, data: makeSyntheticHour(h2, LEAGUES[0], 348) };
      return { status: 404, data: null };
    },
  });

  assert.deepEqual(summary.skippedGaps, [h1]);
  assert.deepEqual(summary.processedHours, [h0, h2]);
  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.lastFinishedHour, h2);
  assert.equal(meta.gaps.some((g) => g.hourId === h1 && !g.resolved), true);
  const report = await checkStoredData(adminDb);
  assert.equal(report.ok, true, JSON.stringify(report));
});

test("broken hour >6h late with later finished hour records gap without overwriting latest", async () => {
  const h0 = Date.UTC(2026, 11, 27, 0, 0, 0) / 1000;
  const h1 = h0 + 3600; // broken empty response (>6h late)
  const h2 = h0 + 7200; // valid
  const nowMs = (h1 + 10 * 3600) * 1000;

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs,
    fetchHour: async (h) => {
      if (h === h0) return { status: 200, data: makeSyntheticHour(h0, LEAGUES[0], 340) };
      if (h === h1) return { status: 200, data: { next_change_id: h2, markets: [] } };
      if (h === h2) return { status: 200, data: makeSyntheticHour(h2, LEAGUES[0], 350) };
      return { status: 404, data: null };
    },
  });

  assert.deepEqual(summary.skippedGaps, [h1]);
  assert.deepEqual(summary.processedHours, [h0, h2]);
  const latest = decodeDocPayload<LatestDocPayload>((await adminDb.doc("latest/conquerors-of-wraeclast").get()).data());
  assert.equal(latest?.hourId, h2);
});

test("missing hour <6h late does NOT skip even if a later hour exists", async () => {
  const h0 = Date.UTC(2026, 11, 27, 10, 0, 0) / 1000;
  const h1 = h0 + 3600; // 404, only 2h old
  const h2 = h0 + 7200; // valid
  const nowMs = (h1 + 3 * 3600) * 1000;

  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs,
    fetchHour: async (h) => {
      if (h === h0) return { status: 200, data: makeSyntheticHour(h0, LEAGUES[0], 340) };
      if (h === h1) return { status: 404, data: null };
      if (h === h2) return { status: 200, data: makeSyntheticHour(h2, LEAGUES[0], 345) };
      return { status: 404, data: null };
    },
  });

  assert.deepEqual(summary.skippedGaps, []);
  assert.deepEqual(summary.processedHours, [h0]);
  assert.equal(summary.stoppedReason, "end_of_stream");
  assert.equal((await readCollectorMeta(adminDb)).lastFinishedHour, h0);
});

test("gap retry runs once a day for 7 days and resolves missing hour into history", async () => {
  const hDue = Date.UTC(2026, 11, 25, 10, 0, 0) / 1000;
  const hTooSoon = Date.UTC(2026, 11, 27, 10, 0, 0) / 1000;
  const hExpired = Date.UTC(2026, 11, 18, 10, 0, 0) / 1000;
  const nowMs = Date.UTC(2026, 11, 28, 12, 0, 0);

  await adminDb.doc("meta/collector").set({
    lastFinishedHour: Date.UTC(2026, 11, 28, 10, 0, 0) / 1000,
    lastFlushedDay: "2026-12-27",
    lastRunUtc: new Date(nowMs).toISOString(),
    lastError: null,
    lockOwner: null,
    lockExpiresAtMs: null,
    gaps: [
      { hourId: hDue, reason: "missing_404", firstSeenUtc: "2026-12-25T18:00:00.000Z", lastRetryUtc: "2026-12-27T10:00:00.000Z", attempts: 1 },
      { hourId: hTooSoon, reason: "missing_404", firstSeenUtc: "2026-12-27T18:00:00.000Z", lastRetryUtc: "2026-12-28T06:00:00.000Z", attempts: 1 },
      { hourId: hExpired, reason: "missing_404", firstSeenUtc: "2026-12-18T18:00:00.000Z", lastRetryUtc: "2026-12-25T18:00:00.000Z", attempts: 7 },
    ],
  });

  const fetched: number[] = [];
  const res = await retryDueGaps(adminDb, {
    leagues: [LEAGUES[0]],
    nowMs,
    fetchHour: async (h) => {
      fetched.push(h);
      if (h === hDue) return { status: 200, data: makeSyntheticHour(hDue, LEAGUES[0], 333) };
      return { status: 404, data: null };
    },
  });

  assert.deepEqual(res.retried, [hDue]);
  assert.deepEqual(res.resolved, [hDue]);
  assert.deepEqual(fetched, [hDue]);

  const meta = await readCollectorMeta(adminDb);
  assert.equal(meta.gaps.find((g) => g.hourId === hDue)?.resolved, true);
  const histDoc = await adminDb.doc(`history/conquerors-of-wraeclast_Metadata_Items_Currency_CurrencyModValues_2026-12`).get();
  const hist = decodeDocPayload<HistoryMonthPayload>(histDoc.data());
  assert.ok(hist?.hours[String(hDue)] !== undefined);
  assert.equal(utcDay(hDue), "2026-12-25");
});

test("404 running hour and next_change_id===id end cleanly with no error", async () => {
  const h0 = Date.UTC(2026, 11, 28, 15, 0, 0) / 1000;
  const nowMs = (h0 + 1800) * 1000;
  const s1 = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs,
    fetchHour: async () => ({ status: 404, data: null }),
  });
  assert.equal(s1.stoppedReason, "end_of_stream");
  assert.equal(s1.lastError, null);

  const s2 = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    startHourIfEmpty: h0,
    nowMs,
    fetchHour: async (h) => ({ status: 200, data: { next_change_id: h, markets: [] } }),
  });
  assert.equal(s2.stoppedReason, "end_of_stream");
  assert.equal(s2.lastError, null);
});

test("concurrent lock blocks a second collector run from writing", async () => {
  const h0 = 1798400400;
  assert.equal(await acquireLock(adminDb, "owner-a", 60_000, 1000), true);
  const summary = await runCatchUp(adminDb, {
    leagues: [LEAGUES[0]],
    itemsMeta,
    owner: "owner-b",
    startHourIfEmpty: h0,
    nowMs: 2000,
    fetchHour: async () => { throw new Error("Should not fetch while locked"); },
  });
  assert.equal(summary.skippedLocked, true);
  await releaseLock(adminDb, "owner-a");
});

test("new league in settings immediately produces latest and today documents", async () => {
  const h0 = Date.UTC(2026, 11, 27, 12, 0, 0) / 1000;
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
  void encodeGz;
});

test("two consecutive runs on legacy hourly state_hours preserve the full prior window", { timeout: 60_000 }, async () => {
  const sc = LEAGUES[0];
  const lSlug = leagueSlug(sc);
  const seedHours = 30;
  for (let i = 0; i < seedHours; i++) {
    const h = meta48.startHour48 + i * 3600;
    const raw = cached48.get(h)!;
    const leagueMarkets = keepDirectMarketsOnly(raw.markets.filter((m) => m.league === sc));
    await adminDb.doc(`state_hours/${lSlug}_${h}`).set({
      hourId: h,
      league: sc,
      updatedAtMs: 1000,
      payloadGz: encodeGz(encodeStateMarkets(leagueMarkets)),
    });
  }
  const hLastSeed = meta48.startHour48 + (seedHours - 1) * 3600;
  const hRun1 = hLastSeed + 3600;
  const hRun2 = hRun1 + 3600;
  await adminDb.doc("meta/collector").set({
    lastFinishedHour: hLastSeed,
    lastFlushedDay: null,
    lastRunUtc: new Date(hLastSeed * 1000).toISOString(),
    lastError: null,
    gaps: [],
    lockOwner: null,
    lockExpiresAtMs: null,
  });

  const countDirect = (doc: LatestDocPayload) => ({
    div: doc.items.filter((it) => ((it.dm ?? 0) & 1) !== 0).length,
    chaos: doc.items.filter((it) => ((it.dm ?? 0) & 2) !== 0).length,
    ex: doc.items.filter((it) => ((it.dm ?? 0) & 4) !== 0).length,
  });

  // Run 1: no daily docs exist yet -> reads all 30 legacy docs, creates 1 daily doc + meta seed.
  const s1 = await runCatchUp(adminDb, {
    leagues: [sc],
    itemsMeta,
    startHourIfEmpty: hRun1,
    nowMs: (hRun1 + 4200) * 1000,
    skipGapRetries: true,
    fetchHour: async (req) => (req === hRun1 ? { status: 200, data: cached48.get(req) ?? null } : { status: 404, data: null }),
  });
  assert.deepEqual(s1.processedHours, [hRun1]);
  const l1 = decodeDocPayload<LatestDocPayload>((await adminDb.doc(`latest/${lSlug}`).get()).data())!;
  const c1 = countDirect(l1);
  assert.ok(c1.div > 100 && c1.chaos > 200 && c1.ex > 200, `Expected high Run 1 direct counts, got ${JSON.stringify(c1)}`);

  // Run 2: fresh call (empty in-memory caches) now that 1 daily doc exists -> must still fill prior 30 legacy hours!
  const s2 = await runCatchUp(adminDb, {
    leagues: [sc],
    itemsMeta,
    startHourIfEmpty: hRun2,
    nowMs: (hRun2 + 4200) * 1000,
    skipGapRetries: true,
    fetchHour: async (req) => (req === hRun2 ? { status: 200, data: cached48.get(req) ?? null } : { status: 404, data: null }),
  });
  assert.deepEqual(s2.processedHours, [hRun2]);
  const l2 = decodeDocPayload<LatestDocPayload>((await adminDb.doc(`latest/${lSlug}`).get()).data())!;
  const c2 = countDirect(l2);
  assert.ok(c2.div > 100 && c2.chaos > 200 && c2.ex > 200, `Expected Run 2 to keep legacy window, got ${JSON.stringify(c2)} (Run 1 was ${JSON.stringify(c1)})`);
  assert.ok(c2.div >= c1.div * 0.85 && c2.chaos >= c1.chaos * 0.85 && c2.ex >= c1.ex * 0.85);
});

const CACHE_WINDOW_START = Date.UTC(2026, 11, 23, 0, 0, 0) / 1000;
const CACHE_TARGET_HOUR = Date.UTC(2026, 11, 30, 11, 0, 0) / 1000; // 12th hour of day 8 (avg day)
const SEED_UPDATED_MS = (CACHE_TARGET_HOUR + 100) * 1000;

interface RawWindowCache {
  hours: Map<number, RawHourResponse>;
}

let cached8Days: RawWindowCache | null = null;
async function load8DayWindow(): Promise<RawWindowCache> {
  if (cached8Days) return cached8Days;
  const hours = new Map<number, RawHourResponse>();
  for (let h = CACHE_WINDOW_START; h <= CACHE_TARGET_HOUR; h += 3600) {
    hours.set(h, JSON.parse(await readFile(path.join(RAW_GGG_DIR, `${h}.json`), "utf8")) as RawHourResponse);
  }
  cached8Days = { hours };
  return cached8Days;
}

async function seedPreTargetWindow(
  rawWindow: RawWindowCache,
  endBeforeHour: number,
  opts?: {
    omitHour?: number;
    includeHourOverride?: { hourId: number; data: RawHourResponse; updatedAtMs: number; leagueOnly?: string };
    updatedAtMs?: number;
  },
): Promise<void> {
  const seedTs = opts?.updatedAtMs ?? SEED_UPDATED_MS;
  const dayCurrent = utcDay(endBeforeHour);
  const lastSeededHour = endBeforeHour - 3600;
  const batchWrites: Array<{ path: string; data: Record<string, unknown> }> = [];

  for (const league of LEAGUES) {
    const lSlug = leagueSlug(league);
    const rows: Array<{ hourId: number; markets: RawMarketRecord[] }> = [];
    for (let h = CACHE_WINDOW_START; h <= lastSeededHour; h += 3600) {
      if (opts?.omitHour === h) continue;
      const override =
        opts?.includeHourOverride?.hourId === h &&
        (!opts.includeHourOverride.leagueOnly || opts.includeHourOverride.leagueOnly === league)
          ? opts.includeHourOverride.data
          : rawWindow.hours.get(h)!;
      const markets = keepDirectMarketsOnly(filterLeagueMarkets(override.markets, league));
      if (markets.length > 0) rows.push({ hourId: h, markets });
    }

    const byDay = new Map<string, Array<{ hourId: number; markets: RawMarketRecord[] }>>();
    for (const row of rows) {
      const d = utcDay(row.hourId);
      const list = byDay.get(d) ?? [];
      list.push(row);
      byDay.set(d, list);
    }
    for (const [dayUtc, dayRows] of byDay) {
      const isOverrideDay =
        opts?.includeHourOverride !== undefined &&
        utcDay(opts.includeHourOverride.hourId) === dayUtc &&
        (!opts.includeHourOverride.leagueOnly || opts.includeHourOverride.leagueOnly === league);
      batchWrites.push({
        path: `state_hours/${lSlug}_day_${dayUtc}`,
        data: {
          dayUtc,
          hourId: dayEndHourId(dayUtc),
          league,
          updatedAtMs: isOverrideDay ? opts!.includeHourOverride!.updatedAtMs : seedTs,
          payloadGz: encodeGz(buildDailyStatePayload(dayUtc, dayRows)),
        },
      });
    }

    const { snapshots: series, state: endSeed } = computeLeagueSeriesWithSeed(
      rows,
      league,
      getTrustThresholds(league),
    );
    const stateMeta: StateMetaPayload = {
      curr: { hourId: rows[rows.length - 1]!.hourId, seed: endSeed },
      prev: null,
    };
    batchWrites.push({
      path: `state_hours/${lSlug}_meta`,
      data: {
        league,
        updatedAtMs: seedTs,
        payloadGz: encodeGz(stateMeta),
      },
    });
    batchWrites.push({
      path: `latest/${lSlug}`,
      data: {
        hourId: rows[rows.length - 1]!.hourId,
        league,
        updatedAtMs: seedTs,
        payloadGz: encodeGz(buildLatestPayload(series.slice(-48), itemsMeta, null)),
      },
    });

    const todayByCat = new Map<ItemCategory, TodayCategoryPayload>();
    for (const s of series.filter((snap) => utcDay(snap.hourId) === dayCurrent)) {
      const divC = s.anchors.divineInChaos;
      if (divC && divC.priceInAnchor > 0) {
        const curr = todayByCat.get("currency") ?? { dayUtc: dayCurrent, league, category: "currency", items: {} };
        curr.items[PAIR_DIV_CHAOS_ID] = {
          ...(curr.items[PAIR_DIV_CHAOS_ID] ?? {}),
          [String(s.hourId)]: [Number(divC.priceInAnchor.toPrecision(5)), Number(divC.itemVolume.toFixed(2)), divC.itemVolume, 2, 1, 0],
        };
        todayByCat.set("currency", curr);
      }
      for (const id of new Set([...Object.keys(s.items), ...Object.keys(s.gaps)])) {
        const tuple = buildHourTupleForItem(s, id);
        if (!tuple) continue;
        const cat = classifyCategory(id, itemsMeta[id]?.itemClass);
        const p = todayByCat.get(cat) ?? { dayUtc: dayCurrent, league, category: cat, items: {} };
        p.items[id] = { ...(p.items[id] ?? {}), [String(s.hourId)]: tuple };
        todayByCat.set(cat, p);
      }
    }
    for (const [cat, payload] of todayByCat) {
      batchWrites.push({
        path: `today/${lSlug}_${cat}`,
        data: { dayUtc: dayCurrent, league, category: cat, updatedAtMs: seedTs, payloadGz: encodeGz(payload) },
      });
    }
  }

  batchWrites.push({
    path: "meta/collector",
    data: {
      lastFinishedHour: lastSeededHour,
      lastFlushedDay: "2026-12-29",
      lastRunUtc: new Date(lastSeededHour * 1000).toISOString(),
      lastError: null,
      gaps: [],
      lockOwner: null,
      lockExpiresAtMs: null,
    },
  });

  for (let i = 0; i < batchWrites.length; i += 200) {
    const batch = adminDb.batch();
    for (const op of batchWrites.slice(i, i + 200)) {
      batch.set(adminDb.doc(op.path), op.data);
    }
    await batch.commit();
  }
}

async function snapshotOutputs(dayUtc: string): Promise<Map<string, Record<string, unknown>>> {
  const out = new Map<string, Record<string, unknown>>();
  for (const col of ["latest", "today"]) {
    const snaps = await adminDb.collection(col).get();
    for (const snap of snaps.docs) {
      out.set(snap.ref.path, snap.data() as Record<string, unknown>);
    }
  }
  for (const league of LEAGUES) {
    const lSlug = leagueSlug(league);
    for (const p of [`state_hours/${lSlug}_day_${dayUtc}`, `state_hours/${lSlug}_meta`]) {
      const snap = await adminDb.doc(p).get();
      if (snap.exists) out.set(p, snap.data() as Record<string, unknown>);
    }
  }
  return out;
}

function assertOutputsByteEqual(
  actual: Map<string, Record<string, unknown>>,
  expected: Map<string, Record<string, unknown>>,
): void {
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [docPath, exp] of expected) {
    const act = actual.get(docPath)!;
    assert.deepEqual(Object.keys(act).sort(), Object.keys(exp).sort(), `Keys mismatch at ${docPath}`);
    for (const k of Object.keys(exp)) {
      if (Buffer.isBuffer(exp[k])) {
        assert.equal(Buffer.isBuffer(act[k]), true, `Expected Buffer at ${docPath}.${k}`);
        assert.equal((act[k] as Buffer).equals(exp[k] as Buffer), true, `Byte mismatch at ${docPath}.${k}`);
      } else {
        assert.deepEqual(act[k], exp[k], `Field mismatch at ${docPath}.${k}`);
      }
    }
  }
}

test("warm state day cache matches no-cache outputs byte-for-byte and cuts bytesRead", { timeout: 120_000 }, async () => {
  const rawWindow = await load8DayWindow();
  const targetDay = utcDay(CACHE_TARGET_HOUR);
  const runNowMs = (CACHE_TARGET_HOUR + 4200) * 1000;
  const cacheDir = await mkdtemp(path.join(tmpdir(), "divview-state-cache-"));

  try {
    // Run A: no cache
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR);
    const ioNoCache = createIoCounter();
    const resNoCache = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      io: ioNoCache,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    assert.deepEqual(resNoCache.processedHours, [CACHE_TARGET_HOUR]);
    const outNoCache = await snapshotOutputs(targetDay);

    // Warm the disk cache by running hour target-3600 against pre-(target-3600) state, then restore exact pre-target DB state.
    await testEnv.clearFirestore();
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR - 3600);
    const ioCold = createIoCounter();
    const resCold = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR - 3600,
      nowMs: runNowMs - 3600 * 1000,
      io: ioCold,
      stateDayCacheDir: cacheDir,
      skipGapRetries: true,
      fetchHour: async (h) =>
        h === CACHE_TARGET_HOUR - 3600 ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null },
    });
    assert.deepEqual(resCold.processedHours, [CACHE_TARGET_HOUR - 3600]);
    assert.equal(ioCold.stateDayCacheMisses, 14);
    assert.equal(ioCold.stateDayCacheHits, 0);

    // Run B: warm cache on exact same pre-target DB state as Run A
    await testEnv.clearFirestore();
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR);
    const ioWarm = createIoCounter();
    const resWarm = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      io: ioWarm,
      stateDayCacheDir: cacheDir,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    assert.deepEqual(resWarm.processedHours, [CACHE_TARGET_HOUR]);
    const outWarm = await snapshotOutputs(targetDay);

    assertOutputsByteEqual(outWarm, outNoCache);
    assert.equal(ioWarm.stateDayCacheHits, 14);
    assert.equal(ioWarm.stateDayCacheMisses, 0);
    assert.equal(ioWarm.reads, ioNoCache.reads);
    assert.equal(ioWarm.writes, ioNoCache.writes);

    const savedPct = (((ioNoCache.bytesRead - ioWarm.bytesRead) / ioNoCache.bytesRead) * 100).toFixed(1);
    console.log(
      `8-day real hourly run (SC+HC) bytesRead: noCache=${ioNoCache.bytesRead} B (reads=${ioNoCache.reads}, writes=${ioNoCache.writes}), ` +
        `cold=${ioCold.bytesRead} B (misses=${ioCold.stateDayCacheMisses}), ` +
        `warm=${ioWarm.bytesRead} B (reads=${ioWarm.reads}, hits=${ioWarm.stateDayCacheHits}, saved=${savedPct}%)`,
    );
    assert.ok(
      ioWarm.bytesRead < ioNoCache.bytesRead * 0.35,
      `Expected warm bytesRead < 35% of noCache (${ioWarm.bytesRead} vs ${ioNoCache.bytesRead})`,
    );
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("gap retry invalidates cached finished day and next run uses the new version", { timeout: 120_000 }, async () => {
  const rawWindow = await load8DayWindow();
  const hGap = Date.UTC(2026, 11, 27, 12, 0, 0) / 1000;
  const gapDay = "2026-12-27";
  const targetDay = utcDay(CACHE_TARGET_HOUR);
  const gapRetryMs = SEED_UPDATED_MS + 10_000;
  const runNowMs = (CACHE_TARGET_HOUR + 4200) * 1000;
  const markerItemId = "Metadata/Items/Currency/CurrencyGapTestMarker";
  const sc = LEAGUES[0];
  const scSlug = leagueSlug(sc);

  const gapBase = rawWindow.hours.get(hGap)!;
  const gapWithMarker: RawHourResponse = {
    next_change_id: gapBase.next_change_id,
    markets: [
      ...gapBase.markets,
      {
        league: sc,
        market_id: `${markerItemId}|${ANCHOR_IDS.DIVINE}`,
        market_pair: [markerItemId, ANCHOR_IDS.DIVINE],
        volume_traded: { [markerItemId]: 50, [ANCHOR_IDS.DIVINE]: 100 },
      },
    ],
  };

  const cacheDir = await mkdtemp(path.join(tmpdir(), "divview-gap-cache-"));
  try {
    // Seed with hGap missing and warm disk cache with that stale version.
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR - 3600, { omitHour: hGap });
    await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR - 3600,
      nowMs: runNowMs - 3600 * 1000,
      stateDayCacheDir: cacheDir,
      skipGapRetries: true,
      fetchHour: async (h) =>
        h === CACHE_TARGET_HOUR - 3600 ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null },
    });
    const staleEntry = await readStateDayCache(cacheDir, sc, scSlug, gapDay);
    assert.ok(staleEntry !== null && staleEntry.updatedAtMs === SEED_UPDATED_MS);

    // Prepare exact pre-target state with hGap missing, then run gap retry WITHOUT touching cacheDir.
    await testEnv.clearFirestore();
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR, { omitHour: hGap });
    await adminDb.doc("meta/collector").set(
      {
        gaps: [
          {
            hourId: hGap,
            reason: "missing_404",
            firstSeenUtc: new Date(hGap * 1000).toISOString(),
            lastRetryUtc: new Date(hGap * 1000).toISOString(),
            attempts: 1,
          },
        ],
      },
      { merge: true },
    );
    const retryRes = await retryDueGaps(adminDb, {
      leagues: [sc],
      nowMs: gapRetryMs,
      fetchHour: async (h) => (h === hGap ? { status: 200, data: gapWithMarker } : { status: 404, data: null }),
    });
    assert.deepEqual(retryRes.resolved, [hGap]);
    const stillStale = await readStateDayCache(cacheDir, sc, scSlug, gapDay);
    assert.ok(stillStale !== null && stillStale.updatedAtMs === SEED_UPDATED_MS);

    // Next run with stale cache must notice updatedAtMs changed and pull the new version.
    const ioAfterGap = createIoCounter();
    const resAfterGap = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      io: ioAfterGap,
      stateDayCacheDir: cacheDir,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    assert.deepEqual(resAfterGap.processedHours, [CACHE_TARGET_HOUR]);
    assert.ok(ioAfterGap.stateDayCacheMisses >= 1);
    const refreshedEntry = await readStateDayCache(cacheDir, sc, scSlug, gapDay);
    assert.ok(refreshedEntry !== null && refreshedEntry.updatedAtMs === gapRetryMs);

    const outAfterGap = await snapshotOutputs(targetDay);
    const latestAfterGap = decodeDocPayload<LatestDocPayload>(outAfterGap.get(`latest/${scSlug}`));
    assert.ok(latestAfterGap?.items.some((it) => it.id === markerItemId), "Expected marker item from gap retry in latest");

    // Compare byte-for-byte against a fresh no-cache run on the exact same post-gap DB state.
    await testEnv.clearFirestore();
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR, { omitHour: hGap });
    await adminDb.doc("meta/collector").set(
      {
        gaps: [
          {
            hourId: hGap,
            reason: "missing_404",
            firstSeenUtc: new Date(hGap * 1000).toISOString(),
            lastRetryUtc: new Date(hGap * 1000).toISOString(),
            attempts: 1,
          },
        ],
      },
      { merge: true },
    );
    const retryRes2 = await retryDueGaps(adminDb, {
      leagues: [sc],
      nowMs: gapRetryMs,
      fetchHour: async (h) => (h === hGap ? { status: 200, data: gapWithMarker } : { status: 404, data: null }),
    });
    assert.deepEqual(retryRes2.resolved, [hGap]);
    await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    const outNoCachePostGap = await snapshotOutputs(targetDay);
    assertOutputsByteEqual(outAfterGap, outNoCachePostGap);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test("broken state day cache files are ignored and overwritten", { timeout: 120_000 }, async () => {
  const rawWindow = await load8DayWindow();
  const targetDay = utcDay(CACHE_TARGET_HOUR);
  const runNowMs = (CACHE_TARGET_HOUR + 4200) * 1000;
  const sc = LEAGUES[0];
  const scSlug = leagueSlug(sc);
  const cacheDir = await mkdtemp(path.join(tmpdir(), "divview-broken-cache-"));

  try {
    // Baseline without cache.
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR);
    await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    const outNoCache = await snapshotOutputs(targetDay);

    // Prepare 3 distinct corruptions for SC finished days.
    await writeFile(path.join(cacheDir, `${scSlug}_day_2026-12-23.bin`), "not valid cache data");

    const fakeGz = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xfe, 0xfd, 0xfc]);
    const wrongLeagueHeader = JSON.stringify({
      v: 1,
      league: LEAGUES[1],
      dayUtc: "2026-12-24",
      updatedAtMs: SEED_UPDATED_MS,
      payloadBytes: fakeGz.length,
    });
    await writeFile(
      path.join(cacheDir, `${scSlug}_day_2026-12-24.bin`),
      Buffer.concat([Buffer.from(`${wrongLeagueHeader}\n`, "utf8"), fakeGz]),
    );

    const corruptGzHeader = JSON.stringify({
      v: 1,
      league: sc,
      dayUtc: "2026-12-25",
      updatedAtMs: SEED_UPDATED_MS,
      payloadBytes: fakeGz.length,
    });
    await writeFile(
      path.join(cacheDir, `${scSlug}_day_2026-12-25.bin`),
      Buffer.concat([Buffer.from(`${corruptGzHeader}\n`, "utf8"), fakeGz]),
    );

    await testEnv.clearFirestore();
    await seedPreTargetWindow(rawWindow, CACHE_TARGET_HOUR);
    const ioBroken = createIoCounter();
    const res = await runCatchUp(adminDb, {
      leagues: LEAGUES,
      itemsMeta,
      startHourIfEmpty: CACHE_TARGET_HOUR,
      nowMs: runNowMs,
      io: ioBroken,
      stateDayCacheDir: cacheDir,
      skipGapRetries: true,
      fetchHour: async (h) => (h === CACHE_TARGET_HOUR ? { status: 200, data: rawWindow.hours.get(h)! } : { status: 404, data: null }),
    });
    assert.deepEqual(res.processedHours, [CACHE_TARGET_HOUR]);
    assert.equal(ioBroken.stateDayCacheMisses, 14);
    assert.equal(ioBroken.stateDayCacheHits, 0);

    const outWithBrokenCache = await snapshotOutputs(targetDay);
    assertOutputsByteEqual(outWithBrokenCache, outNoCache);

    for (const d of ["2026-12-23", "2026-12-24", "2026-12-25"]) {
      const repaired = await readStateDayCache(cacheDir, sc, scSlug, d);
      assert.ok(repaired !== null && repaired.updatedAtMs === SEED_UPDATED_MS, `Expected ${d} cache repaired`);
    }
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
