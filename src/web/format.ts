import iconMapJson from "../../data/icon-map.json";
import { homePath, pairPath, unitFromSlug } from "../shared/routes.ts";
import { ANCHOR_IDS } from "../shared/types.ts";
import { oldPricesNote } from "../shared/freshness.ts";
import { latestCheck } from "./firestore-client.ts";
import { LEAGUE_CONFIG, type CompactItemLatest, type LeagueKey, type UnitKey } from "./types.ts";

const ICON_MAP = iconMapJson as Readonly<Record<string, string>>;

export const FALLBACK_ICON =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='6' fill='none' stroke='%23888' stroke-width='1.5' opacity='.45'/%3E%3C/svg%3E";

export const ORB_IDS: Readonly<Record<UnitKey, string>> = {
  ex: ANCHOR_IDS.EXALTED,
  div: ANCHOR_IDS.DIVINE,
  chaos: ANCHOR_IDS.CHAOS,
};

export const ORB_NAMES: Readonly<Record<UnitKey, string>> = {
  ex: "Exalted",
  div: "Divine",
  chaos: "Chaos",
};

export const ORB_CODES: Readonly<Record<UnitKey, string>> = {
  div: "Div",
  ex: "Exa",
  chaos: "Cha",
};

export const LOGO_SVG =
  `<svg viewBox="0 0 31 32" aria-hidden="true"><path stroke-width="4.2" d="M3 9 13 30 21 13 24 17 29 2"/></svg>`;

const MOON_SVG =
  `<svg class="moon" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>`;
const SUN_SVG =
  `<svg class="sun" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M18.5 5.5l-1.7 1.7M7.2 16.8l-1.7 1.7"/></svg>`;
const SKULL_SVG =
  `<svg class="hc-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a7.5 7.5 0 0 0-7.5 7.5c0 2.5 1.2 4.6 3 5.9V19a1.5 1.5 0 0 0 1.5 1.5h6a1.5 1.5 0 0 0 1.5-1.5v-2.6c1.8-1.3 3-3.4 3-5.9A7.5 7.5 0 0 0 12 3Z"/><circle cx="9.2" cy="11.2" r="1.4"/><circle cx="14.8" cy="11.2" r="1.4"/><path d="M10 17.2v3.3M14 17.2v3.3"/></svg>`;

export const FOOT_HTML =
  `<span>Average of real trades, once an hour. <a href="/how">How it works</a></span><span>This product isn't affiliated with or endorsed by Grinding Gear Games in any way.</span>`;

export const ORB_FULL_NAMES: Readonly<Record<UnitKey, string>> = {
  ex: "Exalted Orb",
  div: "Divine Orb",
  chaos: "Chaos Orb",
};

export const ORB_SLUGS: Readonly<Record<UnitKey, string>> = {
  div: "divine-orb",
  ex: "exalted-orb",
  chaos: "chaos-orb",
};

export function itemHref(slug: string, league: LeagueKey, unit?: UnitKey): string {
  const orb = unitFromSlug(slug);
  if (orb !== null) {
    const targetUnit = unit ?? (orb === "ex" ? "div" : "ex");
    return pairPath({ itemSlug: slug, unit: targetUnit, flip: false, league });
  }
  if (unit !== undefined) {
    return pairPath({ itemSlug: slug, unit, flip: false, league });
  }
  return `${homePath(league) === "/hc" ? "/hc" : ""}/${slug}`;
}

export function esc(s: string): string {
  return String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function iconSrc(itemId: string): string {
  const fn = ICON_MAP[itemId];
  return fn ? `/icons/${fn}` : FALLBACK_ICON;
}

export function iconHtml(itemId: string, alt = "", lazy = false): string {
  const src = iconSrc(itemId);
  const lazyAttr = lazy ? ' loading="lazy" decoding="async"' : "";
  return `<img src="${src}" alt="${esc(alt)}"${lazyAttr} onerror="this.onerror=null;this.src='${FALLBACK_ICON}'">`;
}

export function fmtNum(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "·";
  if (n >= 100) return Math.round(n).toLocaleString("en-US");
  if (n >= 10) return n.toFixed(1);
  if (n >= 1) return n.toFixed(2);
  if (n === 0) return "0";
  if (n >= 0.01) return n.toFixed(3);
  return n.toPrecision(3);
}

/** Short form for traded value: 842, 17.9k, 1.24M. */
export function fmtCompact(n: number): string {
  if (!Number.isFinite(n)) return "·";
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 1 : 2)}M`;
  if (n >= 1e5) return `${Math.round(n / 1e3)}k`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}k`;
  if (n >= 100) return Math.round(n).toLocaleString("en-US");
  if (n >= 10) return n.toFixed(0);
  return n > 0 && n < 0.1 ? "<0.1" : n.toFixed(1);
}

export function unitOfItem(item: Pick<CompactItemLatest, "id" | "pDiv">): UnitKey {
  if (item.id === ORB_IDS.div) return "ex"; // one Divine is always one Divine
  return (item.pDiv ?? 0) >= 1 ? "div" : "ex";
}

export function pricedHtml(n: number | null, unit: UnitKey): string {
  if (n == null || !Number.isFinite(n)) return `<b class="price">·</b>`;
  return `<b class="price">${fmtNum(n)}${iconHtml(ORB_IDS[unit], ORB_NAMES[unit])}</b>`;
}

export function changeHtml(c: number | null | undefined, tag: "em" | "p" | "small" = "em"): string {
  if (c == null || !Number.isFinite(c)) return `<${tag} class="flat">·</${tag}>`;
  if (Math.abs(c) < 0.5) return `<${tag} class="flat">0%</${tag}>`;
  const cls = c > 0 ? "up" : "down";
  const arrow = c > 0 ? "▲" : "▼";
  const txt = Math.abs(c).toLocaleString("en-US", { maximumFractionDigits: 0 });
  return `<${tag} class="${cls}">${arrow} ${txt}%</${tag}>`;
}

export function formatLocalTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}

/** Empty while prices come in as planned, otherwise what is known about why they do not. */
function priceNote(league: LeagueKey, hourId: number, forceLate = false): { text: string; warn: boolean } {
  const from = forceLate ? hourId - 4 * 3600 : hourId;
  const nowSec = Date.now() / 1000;
  const state = forceLate ? "late" : oldPricesNote(from, latestCheck(league), nowSec);
  if (state === "none") return { text: "", warn: false };
  if (state === "checking") return { text: "checking for new prices", warn: false };
  const end = new Date((from + 3600) * 1000);
  const old = nowSec - from > 20 * 3600;
  const day = old ? `${end.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}, ` : "";
  const since = `${day}${formatLocalTime(from + 3600)}`;
  return { text: state === "late" ? `no new prices since ${since}` : `no connection, prices from ${since}`, warn: true };
}

function syncThemeColor(look: "dark" | "light"): void {
  const color = look === "light" ? "#efe9dd" : "#0a0a0a";
  let meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (!meta) {
    meta = document.createElement("meta");
    meta.name = "theme-color";
    document.head.appendChild(meta);
  }
  meta.content = color;
}

function readLook(): string | null {
  try {
    return localStorage.getItem("divview_look");
  } catch {
    return null;
  }
}

export function initLook(): void {
  const q = new URLSearchParams(location.search);
  const raw = q.get("look") || readLook() || "dark";
  const look: "dark" | "light" = raw === "light" ? "light" : "dark";
  document.documentElement.dataset["look"] = look;
  syncThemeColor(look);
  if (q.get("font") === "stix") {
    document.documentElement.dataset["font"] = "stix";
  } else {
    delete document.documentElement.dataset["font"];
  }
}

interface HeaderOptions {
  league: LeagueKey;
  latestHourId: number | null;
  forceLate?: boolean;
  onLeague?: (next: LeagueKey) => void;
}

/** Draws the header once. Afterwards only the league and the time change, so typing in it is safe. */
export function renderHeader(opts: HeaderOptions): void {
  const header = document.getElementById("site-header");
  if (!header) return;

  if (!header.firstElementChild) {
    header.innerHTML = `<a class="logo" aria-label="DivView, start page">Div${LOGO_SVG}iew</a>
      <div class="jump" id="header-search"></div>
      <div class="head-right">
        <p class="league-line"><b></b><span></span></p>
        <div class="tabs" role="group" aria-label="League">
          <button type="button" data-league="sc" aria-label="Softcore" title="Softcore">SC</button>
          <button type="button" data-league="hc" class="hc-tab" aria-label="Hardcore" title="Hardcore">${SKULL_SVG}HC</button>
        </div>
        <button type="button" class="round" id="look-btn" aria-label="Switch between light and dark">${MOON_SVG}${SUN_SVG}</button>
      </div>`;
    document.getElementById("look-btn")?.addEventListener("click", () => {
      const next = document.documentElement.dataset["look"] === "light" ? "dark" : "light";
      document.documentElement.dataset["look"] = next;
      syncThemeColor(next);
      try {
        localStorage.setItem("divview_look", next);
      } catch {
        // Not remembered, still switched.
      }
    });
  }

  header.querySelector<HTMLAnchorElement>(".logo")!.href = homePath(opts.league);
  for (const btn of header.querySelectorAll<HTMLButtonElement>("[data-league]")) {
    const key: LeagueKey = btn.dataset["league"] === "hc" ? "hc" : "sc";
    btn.setAttribute("aria-pressed", String(key === opts.league));
    btn.onclick = () => {
      if (key === opts.league) return;
      if (opts.onLeague) opts.onLeague(key);
      else location.href = homePath(key);
    };
  }

  const line = header.querySelector<HTMLElement>(".league-line")!;
  line.querySelector("b")!.textContent = LEAGUE_CONFIG[opts.league].name;
  const note = opts.latestHourId === null ? null : priceNote(opts.league, opts.latestHourId, opts.forceLate);
  const noteEl = line.querySelector("span")!;
  noteEl.textContent = note?.text ?? "";
  noteEl.classList.toggle("warn", note?.warn ?? false);
}

export function renderFooter(): void {
  const footer = document.getElementById("site-footer");
  if (footer) footer.innerHTML = FOOT_HTML;
}

export function getQueryLeague(): LeagueKey {
  if (/^\/hc(\/|$)/.test(location.pathname)) return "hc";
  return new URLSearchParams(location.search).get("league") === "hc" ? "hc" : "sc";
}

export function itemDocSlug(itemId: string): string {
  return itemId.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 120);
}
