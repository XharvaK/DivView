import { appendFile } from "node:fs/promises";
import type { RawHourResponse } from "../shared/types.ts";
import { GGG_BASE_URL, RELEASE_LAG_PATH } from "./config.ts";
import { ensureParentDir, fetchWithRetry } from "./http.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRepeatArg(): number {
  const idx = process.argv.indexOf("--repeat");
  if (idx === -1) return 1;
  const raw = process.argv[idx + 1];
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 168) {
    throw new Error(`Invalid --repeat value: ${raw}`);
  }
  return n;
}

async function waitForNextHourBoundary(): Promise<void> {
  const now = Date.now();
  const nextHourMs = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
  const waitMs = nextHourMs - now + 2000;
  const nextIso = new Date(nextHourMs).toISOString();
  console.log(`[${new Date(now).toISOString()}] Waiting ${Math.round(waitMs / 1000)}s until ${nextIso}`);
  await sleep(waitMs);
}

async function main(): Promise<void> {
  const repeat = parseRepeatArg();
  const waitNextFlag = process.argv.includes("--wait-next-hour");
  let lastRecordedTargetHour: number | null = null;

  console.log(`[${new Date().toISOString()}] Starting probe-lag (repeat=${repeat})`);

  for (let run = 1; run <= repeat; run++) {
    let now = Date.now();
    let minute = new Date(now).getUTCMinutes();
    let floorHour = Math.floor(now / 1000 / 3600) * 3600;
    let targetHour = floorHour - 3600;

    if ((waitNextFlag && run === 1) || minute >= 15 || targetHour === lastRecordedTargetHour) {
      await waitForNextHourBoundary();
      now = Date.now();
      floorHour = Math.floor(now / 1000 / 3600) * 3600;
      targetHour = floorHour - 3600;
    }

    const targetHourUtc = new Date(targetHour * 1000).toISOString();
    const url = `${GGG_BASE_URL}/${targetHour}`;
    console.log(`[${new Date().toISOString()}] Run ${run}/${repeat}: probing ${targetHour} (${targetHourUtc})`);

    let attempts = 0;
    let found = false;
    while (
      new Date().getUTCMinutes() < 15 &&
      Math.floor(Date.now() / 1000 / 3600) * 3600 === floorHour
    ) {
      attempts++;
      try {
        const res = await fetchWithRetry(url, { allow404: true, maxRetries: 1 });
        if (res.status === 200 && res.text !== null) {
          const data = JSON.parse(res.text) as RawHourResponse;
          const nextId = Number(data.next_change_id);
          if (Number.isFinite(nextId) && nextId !== targetHour) {
            const nowMs = Date.now();
            const delaySeconds = Math.round((nowMs - floorHour * 1000) / 1000);
            const record = {
              targetHour,
              targetHourUtc,
              first200Utc: new Date(nowMs).toISOString(),
              delaySeconds,
              attempts,
            };
            await ensureParentDir(RELEASE_LAG_PATH);
            await appendFile(RELEASE_LAG_PATH, JSON.stringify(record) + "\n", "utf8");
            console.log(`[${new Date(nowMs).toISOString()}] Recorded: ${JSON.stringify(record)}`);
            lastRecordedTargetHour = targetHour;
            found = true;
            break;
          }
        }
        console.log(`[${new Date().toISOString()}] Attempt ${attempts}: status=${res.status}, not ready`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[${new Date().toISOString()}] Attempt ${attempts} error: ${msg}`);
      }

      const remainingMin = 15 - new Date().getUTCMinutes();
      if (remainingMin <= 1) {
        break;
      }
      await sleep(60_000);
    }

    if (!found) {
      console.log(
        `[${new Date().toISOString()}] Target ${targetHour} (${targetHourUtc}) unavailable in :00-:14 after ${attempts} attempts.`,
      );
      lastRecordedTargetHour = targetHour;
    }
  }

  console.log(`[${new Date().toISOString()}] Completed ${repeat} probe-lag runs.`);
}

await main();
