import iconMapJson from "../../data/icon-map.json";
import { ANCHOR_IDS } from "../shared/types.ts";
import type { CompactItemLatest, LeagueKey, UnitKey } from "./types.ts";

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

export const MOON_SVG =
  `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>`;

export const FOOT_HTML =
  `<span>Average of real trades, once an hour. <a href="how.html">How it works</a></span><span>This product isn't affiliated with or endorsed by Grinding Gear Games in any way.</span>`;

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
  if (n >= 0.01) return n.toFixed(3);
  return n.toPrecision(2);
}

export function unitOfItem(item: Pick<CompactItemLatest, "pDiv">): UnitKey {
  return (item.pDiv ?? 0) >= 1 ? "div" : "ex";
}

export function priceInUnit(
  item: Pick<CompactItemLatest, "pEx" | "pDiv" | "pC">,
  unit: UnitKey,
): number | null {
  return unit === "div" ? item.pDiv : unit === "chaos" ? item.pC : item.pEx;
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
  const txt = Math.abs(c) >= 1000 ? "999+" : Math.abs(c).toFixed(0);
  return `<${tag} class="${cls}">${arrow} ${txt}%</${tag}>`;
}

export function formatLocalTime(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatAge(latestHourId: number, forceLate = false): { text: string; isLate: boolean } {
  const endSec = latestHourId + 3600;
  if (forceLate) {
    return { text: `${formatLocalTime(endSec)}, 4 hours ago`, isLate: true };
  }
  const ageMin = Math.max(0, Math.round((Date.now() / 1000 - endSec) / 60));
  if (ageMin > 180) {
    const hrs = Math.round(ageMin / 60);
    return { text: `${formatLocalTime(endSec)}, ${hrs} hours ago`, isLate: true };
  }
  if (ageMin >= 90) {
    const hrs = Math.round(ageMin / 60);
    return { text: `${formatLocalTime(endSec)}, ${hrs} hours ago`, isLate: false };
  }
  return { text: `${formatLocalTime(endSec)}, ${ageMin} minutes ago`, isLate: false };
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

export function initLook(): void {
  const q = new URLSearchParams(location.search);
  const raw = q.get("look") || localStorage.getItem("divview_look") || "dark";
  const look: "dark" | "light" = raw === "light" ? "light" : "dark";
  document.documentElement.dataset["look"] = look;
  syncThemeColor(look);
  if (q.get("font") === "stix") {
    document.documentElement.dataset["font"] = "stix";
  } else {
    delete document.documentElement.dataset["font"];
  }
}

export function renderHeader(opts: {
  league: LeagueKey;
  latestHourId: number | null;
  forceLate: boolean;
  onLeague?: (next: LeagueKey) => void;
}): void {
  const header = document.getElementById("site-header");
  if (!header) return;
  const age = opts.latestHourId !== null ? formatAge(opts.latestHourId, opts.forceLate) : null;
  document.body.classList.toggle("late", age?.isLate ?? false);

  header.innerHTML = `<a class="logo" href="index.html?league=${opts.league}" aria-label="DivView, start page">Div${LOGO_SVG}iew</a>
    <p class="when"><i></i>${age ? esc(age.text) : "Loading…"}</p>
    <div class="seg" role="group" aria-label="League">
      <button type="button" data-league="sc" aria-pressed="${opts.league === "sc"}">Softcore</button>
      <button type="button" data-league="hc" aria-pressed="${opts.league === "hc"}">Hardcore</button>
    </div>
    <button type="button" class="round" id="look-btn" aria-label="Light or dark">${MOON_SVG}</button>`;

  const lookBtn = document.getElementById("look-btn");
  lookBtn?.addEventListener("click", () => {
    const next: "dark" | "light" = document.documentElement.dataset["look"] === "light" ? "dark" : "light";
    document.documentElement.dataset["look"] = next;
    syncThemeColor(next);
    localStorage.setItem("divview_look", next);
  });

  if (opts.onLeague) {
    header.querySelectorAll<HTMLButtonElement>("[data-league]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = (btn.dataset["league"] === "hc" ? "hc" : "sc") as LeagueKey;
        if (next === opts.league) return;
        opts.onLeague!(next);
      });
    });
  } else {
    header.querySelectorAll<HTMLButtonElement>("[data-league]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset["league"] === "hc" ? "hc" : "sc";
        location.href = `index.html?league=${next}`;
      });
    });
  }
}

export function renderFooter(): void {
  const footer = document.getElementById("site-footer");
  if (footer) footer.innerHTML = FOOT_HTML;
}

export function getQueryLeague(): LeagueKey {
  return new URLSearchParams(location.search).get("league") === "hc" ? "hc" : "sc";
}

export function itemDocSlug(itemId: string): string {
  return itemId.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 120);
}
