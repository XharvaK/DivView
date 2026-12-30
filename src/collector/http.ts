import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { GGG_BASE_URL, MAX_CONCURRENCY, MIN_GGG_GAP_MS, USER_AGENT } from "./config.ts";

export interface SavedHttpMeta {
  url: string;
  status: number;
  fetchedAtUtc: string;
  headers: {
    date: string | null;
    lastModified: string | null;
    etag: string | null;
    age: string | null;
    cacheControl: string | null;
    contentType: string | null;
    contentLength: string | null;
  };
}

export interface HttpFetchResult {
  status: number;
  text: string | null;
  meta: SavedHttpMeta;
}

class Semaphore {
  private active = 0;
  private queue: Array<() => void> = [];
  private readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.limit) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const semaphore = new Semaphore(MAX_CONCURRENCY);
let lastGggRequestMs = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.ceil(Number(trimmed) * 1000);
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const diff = dateMs - Date.now();
    return diff > 0 ? diff : 0;
  }
  return null;
}

export async function fetchWithRetry(
  url: string,
  opts: { allow404?: boolean; maxRetries?: number } = {},
): Promise<HttpFetchResult> {
  const allow404 = opts.allow404 ?? false;
  const maxRetries = opts.maxRetries ?? 5;

  return semaphore.run(async () => {
    const isGgg = url.startsWith(GGG_BASE_URL);
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (isGgg) {
        const wait = lastGggRequestMs + MIN_GGG_GAP_MS - Date.now();
        if (wait > 0) await sleep(wait);
        lastGggRequestMs = Date.now();
      }
      const response = await fetch(url, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "application/json",
        },
      });

      const meta: SavedHttpMeta = {
        url,
        status: response.status,
        fetchedAtUtc: new Date().toISOString(),
        headers: {
          date: response.headers.get("date"),
          lastModified: response.headers.get("last-modified"),
          etag: response.headers.get("etag"),
          age: response.headers.get("age"),
          cacheControl: response.headers.get("cache-control"),
          contentType: response.headers.get("content-type"),
          contentLength: response.headers.get("content-length"),
        },
      };

      if (response.status === 404 && allow404) {
        return { status: 404, text: null, meta };
      }

      if (response.ok) {
        const text = await response.text();
        return { status: response.status, text, meta };
      }

      const retryable = response.status === 429 || response.status >= 500;
      if (retryable && attempt < maxRetries) {
        const retryAfter = parseRetryAfterMs(response.headers.get("retry-after"));
        const backoffMs = Math.min(60_000, 1000 * 2 ** attempt);
        const waitMs = retryAfter !== null ? Math.max(retryAfter, 500) : backoffMs;
        console.warn(
          `HTTP ${response.status} for ${url}; retrying in ${waitMs}ms (attempt ${attempt + 1}/${maxRetries})`,
        );
        await sleep(waitMs);
        continue;
      }

      const bodyPreview = (await response.text()).slice(0, 300);
      throw new Error(`HTTP ${response.status} for ${url}: ${bodyPreview}`);
    }

    throw new Error(`Exhausted retries for ${url}`);
  });
}

export async function ensureParentDir(filePath: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
}

export async function fetchCachedJson<T>(
  url: string,
  cachePath: string,
  opts: { saveMetaPath?: string; allow404?: boolean } = {},
): Promise<{ data: T | null; fromCache: boolean; meta: SavedHttpMeta | null }> {
  if (existsSync(cachePath)) {
    const raw = await readFile(cachePath, "utf8");
    let meta: SavedHttpMeta | null = null;
    if (opts.saveMetaPath && existsSync(opts.saveMetaPath)) {
      meta = JSON.parse(await readFile(opts.saveMetaPath, "utf8")) as SavedHttpMeta;
    }
    return { data: JSON.parse(raw) as T, fromCache: true, meta };
  }

  const res = await fetchWithRetry(url, { allow404: opts.allow404 });
  if (res.status === 404 || res.text === null) {
    if (opts.saveMetaPath) {
      await ensureParentDir(opts.saveMetaPath);
      await writeFile(opts.saveMetaPath, JSON.stringify(res.meta, null, 2), "utf8");
    }
    return { data: null, fromCache: false, meta: res.meta };
  }

  const parsed = JSON.parse(res.text) as T;
  await ensureParentDir(cachePath);
  await writeFile(cachePath, res.text, "utf8");
  if (opts.saveMetaPath) {
    await ensureParentDir(opts.saveMetaPath);
    await writeFile(opts.saveMetaPath, JSON.stringify(res.meta, null, 2), "utf8");
  }
  return { data: parsed, fromCache: false, meta: res.meta };
}
