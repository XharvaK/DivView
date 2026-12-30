import type { Interval } from "./candles.ts";
import type { Unit } from "./units.ts";

export type LeagueKey = "sc" | "hc";

export const ORB_PATH_SLUG: Readonly<Record<Unit, string>> = {
  div: "divine",
  ex: "exalted",
  chaos: "chaos",
};

export const ORB_CANONICAL_ITEM_SLUG: Readonly<Record<Unit, string>> = {
  div: "divine-orb",
  ex: "exalted-orb",
  chaos: "chaos-orb",
};

const INTERVALS: readonly Interval[] = ["1h", "4h", "1d", "1w"];
const UNITS: readonly Unit[] = ["ex", "div", "chaos"];

export function unitFromSlug(slug: string): Unit | null {
  const s = slug.toLowerCase();
  if (s === "divine" || s === "divine-orb" || s === "div") return "div";
  if (s === "exalted" || s === "exalted-orb" || s === "ex") return "ex";
  if (s === "chaos" || s === "chaos-orb") return "chaos";
  return null;
}

export function canonicalItemSlug(slug: string): string {
  const u = unitFromSlug(slug);
  return u ? ORB_CANONICAL_ITEM_SLUG[u] : slug;
}

export function shortSlug(slug: string): string {
  const u = unitFromSlug(slug);
  return u ? ORB_PATH_SLUG[u] : slug;
}

export const SITE_URL = "https://divview.web.app";

/** The one address of an item for search engines. The three orbs have one for each pair. */
export function canonicalPath(itemSlug: string, unit: Unit, league: LeagueKey): string {
  return pairPath({ itemSlug, unit, flip: false, league });
}

const ORB_TITLES: Readonly<Record<Unit, string>> = { div: "Divine", ex: "Exalted", chaos: "Chaos" };

/** Tab and search result title. The item comes first, because tabs cut off the end. */
export function pageTitle(itemSlug: string, name: string, unit: Unit, league: LeagueKey): string {
  const what = unitFromSlug(itemSlug) === null ? `${name} price` : `${name} to ${ORB_TITLES[unit]} price`;
  return `${what} · PoE2${league === "hc" ? " Hardcore" : ""} · DivView`;
}

export function homePath(league: LeagueKey): string {
  return league === "hc" ? "/hc" : "/";
}

export interface PairPathOptions {
  itemSlug: string;
  unit: Unit;
  flip: boolean;
  defaultUnit?: Unit | null;
  league: LeagueKey;
  interval?: Interval;
  log?: boolean;
  band?: boolean;
}

export function pairPath(opts: PairPathOptions): string {
  const itemOrb = unitFromSlug(opts.itemSlug);
  const left = opts.flip ? ORB_PATH_SLUG[opts.unit] : shortSlug(opts.itemSlug);
  const right = opts.flip ? shortSlug(opts.itemSlug) : ORB_PATH_SLUG[opts.unit];
  const prefix = opts.league === "hc" ? "/hc" : "";

  let path: string;
  if (itemOrb !== null) {
    path = `${prefix}/${left}/${right}`;
  } else if (
    !opts.flip &&
    (opts.defaultUnit === undefined || opts.defaultUnit === null || opts.unit === opts.defaultUnit)
  ) {
    path = `${prefix}/${left}`;
  } else {
    path = `${prefix}/${left}/${right}`;
  }

  const q = new URLSearchParams();
  if (opts.interval && opts.interval !== "1h") q.set("i", opts.interval);
  if (opts.log) q.set("log", "1");
  if (opts.band) q.set("band", "1");
  const qs = q.toString();
  return qs ? `${path}?${qs}` : path;
}

export interface ParsedItemRoute {
  league: LeagueKey;
  wanted: string;
  unit: Unit | null;
  flip: boolean;
  interval: Interval;
  showLog: boolean;
  showBand: boolean;
  invalidPath: boolean;
}

function parseInterval(params: URLSearchParams): Interval {
  const hit = INTERVALS.find((i) => i === params.get("i"));
  if (hit) return hit;
  const span = params.get("span");
  return span === "league" ? "1d" : span === "168" || span === "720" ? "4h" : "1h";
}

function safeDecode(seg: string): string {
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

export function parseItemRoute(pathname: string, search: string): ParsedItemRoute {
  const params = new URLSearchParams(search);
  const interval = parseInterval(params);
  const showLog = params.get("log") === "1";
  const showBand = params.get("band") === "1";
  let league: LeagueKey = params.get("league") === "hc" ? "hc" : "sc";

  const isLegacy =
    pathname === "/item.html" ||
    pathname === "/item" ||
    pathname === "/item/" ||
    params.has("item") ||
    params.has("id");

  if (isLegacy) {
    const rawWanted = params.get("item") || params.get("id") || "divine-orb";
    const unit = UNITS.find((u) => u === params.get("unit")) ?? null;
    const flip = params.get("flip") === "1";
    return {
      league,
      wanted: canonicalItemSlug(rawWanted),
      unit,
      flip,
      interval,
      showLog,
      showBand,
      invalidPath: false,
    };
  }

  const segments = pathname
    .split("/")
    .filter((s) => s.length > 0)
    .map(safeDecode);

  if (segments[0]?.toLowerCase() === "hc") {
    league = "hc";
    segments.shift();
  }

  if (segments.length === 0) {
    return { league, wanted: "divine-orb", unit: null, flip: false, interval, showLog, showBand, invalidPath: false };
  }
  if (segments.length === 1) {
    return {
      league,
      wanted: canonicalItemSlug(segments[0]!),
      unit: null,
      flip: false,
      interval,
      showLog,
      showBand,
      invalidPath: false,
    };
  }
  if (segments.length === 2) {
    const [a, b] = segments as [string, string];
    const aOrb = unitFromSlug(a);
    const bOrb = unitFromSlug(b);
    if (bOrb !== null && aOrb !== bOrb) {
      return {
        league,
        wanted: canonicalItemSlug(a),
        unit: bOrb,
        flip: false,
        interval,
        showLog,
        showBand,
        invalidPath: false,
      };
    }
    if (aOrb !== null && bOrb === null) {
      return {
        league,
        wanted: canonicalItemSlug(b),
        unit: aOrb,
        flip: true,
        interval,
        showLog,
        showBand,
        invalidPath: false,
      };
    }
  }

  return {
    league,
    wanted: segments.join("/"),
    unit: null,
    flip: false,
    interval,
    showLog,
    showBand,
    invalidPath: true,
  };
}
