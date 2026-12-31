import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

interface StateDayCacheHeader {
  v: 1;
  league: string;
  dayUtc: string;
  updatedAtMs: number;
  payloadBytes: number;
}

export interface StateDayCacheEntry {
  updatedAtMs: number;
  payloadGz: Buffer;
}

const MAX_HEADER_BYTES = 512;
const DAY_FILE_RE = /_day_(\d{4}-\d{2}-\d{2})\.bin$/;

function cacheFilePath(cacheDir: string, slug: string, dayUtc: string): string {
  return path.join(cacheDir, `${slug}_day_${dayUtc}.bin`);
}

function isGzipHeader(buf: Buffer | Uint8Array): boolean {
  return buf.byteLength > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

export async function readStateDayCache(
  cacheDir: string,
  league: string,
  slug: string,
  dayUtc: string,
): Promise<StateDayCacheEntry | null> {
  try {
    const filePath = cacheFilePath(cacheDir, slug, dayUtc);
    const buf = await readFile(filePath);
    const limit = Math.min(buf.length, MAX_HEADER_BYTES);
    const newlineIdx = buf.subarray(0, limit).indexOf(0x0a);
    if (newlineIdx <= 0) return null;

    const parsed = JSON.parse(buf.subarray(0, newlineIdx).toString("utf8")) as Partial<StateDayCacheHeader>;
    if (
      parsed.v !== 1 ||
      parsed.league !== league ||
      parsed.dayUtc !== dayUtc ||
      typeof parsed.updatedAtMs !== "number" ||
      !Number.isFinite(parsed.updatedAtMs) ||
      typeof parsed.payloadBytes !== "number" ||
      !Number.isInteger(parsed.payloadBytes) ||
      parsed.payloadBytes <= 2
    ) {
      return null;
    }

    const payloadGz = buf.subarray(newlineIdx + 1);
    if (payloadGz.length !== parsed.payloadBytes || !isGzipHeader(payloadGz)) {
      return null;
    }

    return {
      updatedAtMs: parsed.updatedAtMs,
      payloadGz: Buffer.from(payloadGz),
    };
  } catch {
    return null;
  }
}

export async function writeStateDayCache(
  cacheDir: string,
  league: string,
  slug: string,
  dayUtc: string,
  updatedAtMs: number,
  payloadGz: Buffer | Uint8Array,
): Promise<void> {
  try {
    if (!Number.isFinite(updatedAtMs) || !isGzipHeader(payloadGz)) return;
    await mkdir(cacheDir, { recursive: true });
    const raw = Buffer.isBuffer(payloadGz) ? payloadGz : Buffer.from(payloadGz);
    const header: StateDayCacheHeader = {
      v: 1,
      league,
      dayUtc,
      updatedAtMs,
      payloadBytes: raw.byteLength,
    };
    const headerBuf = Buffer.from(`${JSON.stringify(header)}\n`, "utf8");
    const filePath = cacheFilePath(cacheDir, slug, dayUtc);
    const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2)}`;
    try {
      await writeFile(tmpPath, Buffer.concat([headerBuf, raw]));
      await rename(tmpPath, filePath);
    } catch {
      try {
        await unlink(tmpPath);
      } catch {
        // Ignore cleanup failure.
      }
    }
  } catch {
    // Cache writes must never fail a collector run.
  }
}

export async function pruneStateDayCache(
  cacheDir: string,
  minKeepDayUtc: string,
): Promise<void> {
  try {
    const entries = await readdir(cacheDir);
    await Promise.all(
      entries.map(async (name) => {
        const match = DAY_FILE_RE.exec(name);
        if (!match) return;
        const dayUtc = match[1];
        if (!dayUtc || dayUtc >= minKeepDayUtc) return;
        try {
          await unlink(path.join(cacheDir, name));
        } catch {
          // Ignore individual unlink failure.
        }
      }),
    );
  } catch {
    // Missing or unreadable cache dir must never fail a collector run.
  }
}
