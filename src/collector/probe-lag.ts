import { appendFile } from "node:fs/promises";
import type { RawHourResponse } from "../shared/types.ts";
import { GGG_BASE_URL, RELEASE_LAG_PATH } from "./config.ts";
import { ensureParentDir, fetchWithRetry } from "./http.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const waitNext = process.argv.includes("--wait-next-hour");
  if (waitNext) {
    const now = Date.now();
    const nextHourMs = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
    const waitMs = nextHourMs - now + 2000;
    console.log(`Waiting ${Math.round(waitMs / 1000)}s for next UTC hour boundary...`);
    await sleep(waitMs);
  }

  const startMinute = new Date().getUTCMinutes();
  if (startMinute >= 15) {
    console.log(
      `Current UTC minute is :${String(startMinute).padStart(2, "0")} (outside :00-:14 window). Exiting.`,
    );
    return;
  }

  const floorHour = Math.floor(Date.now() / 1000 / 3600) * 3600;
  const targetHour = floorHour - 3600;
  const targetHourUtc = new Date(targetHour * 1000).toISOString();
  const url = `${GGG_BASE_URL}/${targetHour}`;

  let attempts = 0;
  while (new Date().getUTCMinutes() < 15 && Math.floor(Date.now() / 1000 / 3600) * 3600 === floorHour) {
    attempts++;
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
        console.log("Recorded release lag:", JSON.stringify(record));
        return;
      }
    }

    const remainingMin = 15 - new Date().getUTCMinutes();
    if (remainingMin <= 1) {
      break;
    }
    await sleep(60_000);
  }

  console.log(`Target hour ${targetHour} (${targetHourUtc}) was not available within :00-:14 after ${attempts} attempts.`);
}

await main();
