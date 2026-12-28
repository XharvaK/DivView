import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { hourText, plainChange, plainPrice, priceListId, trustNote } from "../shared/price-list.ts";
import { SITE_URL, canonicalPath, homePath, pageTitle } from "../shared/routes.ts";
import { ANCHOR_IDS } from "../shared/types.ts";
import { changeIn, priceIn, type Unit } from "../shared/units.ts";
import { categoryOf } from "../web/categories.ts";
import { CATEGORY_LABELS, LEAGUE_CONFIG, type CompactItemLatest, type LatestDocPayload, type LeagueKey } from "../web/types.ts";

/**
 * Runs after `vite build` and adds what search engines and AI assistants read, because most of them
 * do not run the site's code: a page with real text for every item, sitemap.xml, robots.txt and
 * llms.txt. Visitors see the same site as before. The text leaves as soon as the prices have loaded.
 */

const PROJECT_ID = process.env["VITE_FIREBASE_PROJECT_ID"] || "divview-poe2";
// Brackets are encoded, because many readers cut an address off at a bracket.
const DOCS = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/%28default%29/documents`;
const DIST = "dist";
const LEAGUES: readonly LeagueKey[] = ["sc", "hc"];
const UNITS: readonly Unit[] = ["ex", "div", "chaos"];
const UNIT_NAMES: Readonly<Record<Unit, string>> = { ex: "Exalted Orb", div: "Divine Orb", chaos: "Chaos Orb" };
const UNIT_IDS: Readonly<Record<Unit, string>> = { ex: ANCHOR_IDS.EXALTED, div: ANCHOR_IDS.DIVINE, chaos: ANCHOR_IDS.CHAOS };
const NEIGHBOURS = 6;
const HOME_ITEMS = 40;

const leagueLabel = (l: LeagueKey): string => `${LEAGUE_CONFIG[l].name} (${l === "hc" ? "Hardcore" : "Softcore"})`;
const listUrl = (l: LeagueKey): string => `${DOCS}/latest/${priceListId(LEAGUE_CONFIG[l].slug)}`;
const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function loadPrices(league: LeagueKey): Promise<LatestDocPayload> {
  const url = `${DOCS}/latest/${LEAGUE_CONFIG[league].slug}`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const doc = (await res.json()) as { fields?: { payloadGz?: { bytesValue?: string } } };
      const packed = doc.fields?.payloadGz?.bytesValue;
      if (!packed) throw new Error("the answer holds no prices");
      return JSON.parse(gunzipSync(Buffer.from(packed, "base64")).toString("utf8")) as LatestDocPayload;
    } catch (err) {
      if (attempt === 3) throw new Error(`Item pages need the current prices, but ${url} failed: ${String(err)}`);
      await new Promise((done) => setTimeout(done, attempt * 2000));
    }
  }
}

function fill(template: string, page: { title?: string; description?: string; path: string | null; text: string }): string {
  for (const mark of ["<!--page-head-->", "<!--page-text-->"]) {
    if (template.split(mark).length !== 2) throw new Error(`The page template needs ${mark} exactly once.`);
  }
  let html = template
    .replace("<!--page-head-->", () => (page.path === null ? "" : `<link rel="canonical" href="${SITE_URL}${page.path}" />`))
    .replace("<!--page-text-->", () => page.text);
  if (page.title) html = html.replace(/<title>[^<]*<\/title>/, () => `<title>${esc(page.title!)}</title>`);
  if (page.description) {
    html = html.replace(/<meta name="description" content="[^"]*"/, () => `<meta name="description" content="${esc(page.description!)}"`);
  }
  return html;
}

const link = (href: string, text: string): string => `<a href="${href}">${esc(text)}</a>`;

/** Where to find prices that are newer than the text of a published page. */
function newestText(league: LeagueKey): string {
  return `<p>The numbers in this text were written when the page was published. The newest prices of all items, renewed every hour, as plain text: <a href="${listUrl(league)}">${listUrl(league)}</a>. Instructions for AI assistants: <a href="/llms.txt">${SITE_URL}/llms.txt</a>.</p>`;
}

const block = (html: string): string => `<div class="sr" id="page-text">${html}</div>`;

function worth(it: CompactItemLatest, d: LatestDocPayload): string {
  return UNITS.filter((u) => UNIT_IDS[u] !== it.id)
    .map((u) => `${plainPrice(priceIn(it, u, d.anchors))} ${UNIT_NAMES[u]}`)
    .join(" = ");
}

function trustText(it: CompactItemLatest): string {
  const note = trustNote(it);
  if (note === "ok") return `${it.u} traded in that hour.`;
  if (note === "unusual") return "This price is unusual: more than 5 times away from its own 24-hour median. Do not rely on it.";
  if (note === "few trades") return `Only few trades in that hour (${it.u} traded), so this price can jump.`;
  return it.age === undefined ? "It was not traded in that hour." : `It was not traded in that hour. This price is ${it.age} hours old.`;
}

/** The next few items of the same category, so that every page is linked from others. */
function neighbours(it: CompactItemLatest, d: LatestDocPayload): CompactItemLatest[] {
  const same = d.items.filter((o) => categoryOf(o) === categoryOf(it)).sort((a, b) => a.n.localeCompare(b.n));
  const at = same.indexOf(it);
  return Array.from({ length: Math.min(NEIGHBOURS, same.length - 1) }, (_, i) => same[(at + 1 + i) % same.length]!);
}

const mainUnit = (it: CompactItemLatest): Unit => (it.id === UNIT_IDS.ex ? "div" : "ex");

async function write(sitePath: string, html: string): Promise<void> {
  const file = path.join(DIST, `${sitePath}.html`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, html);
}

async function main(): Promise<void> {
  const [itemTemplate, homeTemplate, howTemplate, sc, hc] = await Promise.all([
    readFile(path.join(DIST, "item.html"), "utf8"),
    readFile(path.join(DIST, "index.html"), "utf8"),
    readFile(path.join(DIST, "how.html"), "utf8"),
    ...LEAGUES.map(loadPrices),
  ] as [Promise<string>, Promise<string>, Promise<string>, Promise<LatestDocPayload>, Promise<LatestDocPayload>]);
  const prices: Record<LeagueKey, LatestDocPayload> = { sc, hc };
  const addresses: Array<{ path: string; hourId: number }> = [];
  const jobs: Array<Promise<void>> = [];

  for (const league of LEAGUES) {
    const d = prices[league];
    const other = league === "sc" ? "hc" : "sc";
    const inOther = new Set(prices[other].items.map((it) => it.s));
    const when = `${hourText(d.hourId)}, ${leagueLabel(league)}`;

    for (const it of d.items) {
      const isOrb = UNITS.some((u) => UNIT_IDS[u] === it.id);
      const change = it.t === "g" ? null : changeIn(it, "ex", d.anchors);
      const units = isOrb ? UNITS.filter((u) => UNIT_IDS[u] !== it.id) : [mainUnit(it)];
      for (const unit of units) {
        const at = canonicalPath(it.s, unit, league);
        const price = isOrb ? `${plainPrice(priceIn(it, unit, d.anchors))} ${UNIT_NAMES[unit]}` : worth(it, d);
        const text = [
          `<h1>${esc(it.n)}: price in Path of Exile 2</h1>`,
          `<p>1 ${esc(it.n)} = ${price} (${when}).${change === null ? "" : ` ${plainChange(change)} in 24 hours, measured in Exalted Orb.`} ${trustText(it)}</p>`,
          "<p>This is the average of all trades completed on the in-game Currency Exchange in that hour, not a live offer.</p>",
          newestText(league),
          `<p>Category: ${CATEGORY_LABELS[categoryOf(it)]}. See also: ${neighbours(it, d)
            .map((o) => link(canonicalPath(o.s, mainUnit(o), league), o.n))
            .join(", ")}, ${link(homePath(league), "all items")}${
            inOther.has(it.s) ? `, ${link(canonicalPath(it.s, unit, other), `${it.n} in ${other === "hc" ? "Hardcore" : "Softcore"}`)}` : ""
          }.</p>`,
        ].join("");
        jobs.push(
          write(
            at,
            fill(itemTemplate, {
              title: pageTitle(it.s, it.n, unit, league),
              description: `1 ${it.n} = ${price} on ${hourText(d.hourId)}. Path of Exile 2 price chart, updated every hour from real Currency Exchange trades. ${leagueLabel(league)}.`,
              path: at,
              text: block(text),
            }),
          ),
        );
        addresses.push({ path: at, hourId: d.hourId });
      }
    }

    const top = [...d.items].sort((a, b) => b.vDiv - a.vDiv).slice(0, HOME_ITEMS);
    const home = fill(homeTemplate, {
      ...(league === "hc" ? { title: "DivView · Path of Exile 2 Hardcore currency prices and charts" } : {}),
      path: homePath(league),
      text: block(
        `<p>1 Divine Orb = ${plainPrice(d.anchors.divEx.p)} Exalted Orb = ${plainPrice(d.anchors.divC.p)} Chaos Orb. 1 Chaos Orb = ${plainPrice(d.anchors.chaosEx.p)} Exalted Orb (${when}).</p>${newestText(league)}<p>Most traded items:</p><ul>${top
          .map((it) => `<li>${link(canonicalPath(it.s, mainUnit(it), league), it.n)}: ${worth(it, d)}</li>`)
          .join("")}</ul>`,
      ),
    });
    jobs.push(write(league === "hc" ? "/hc" : "/index", home));
    addresses.push({ path: homePath(league), hourId: d.hourId });
  }

  // Less common addresses, such as /fracturing-orb/divine, are all answered with this one page.
  jobs.push(write("/item", fill(itemTemplate, { path: null, text: block(`<p>Path of Exile 2 currency prices.</p>${newestText("sc")}`) })));
  jobs.push(writeFile(path.join(DIST, "how.html"), howTemplate.replace("<!--page-head-->", `<link rel="canonical" href="${SITE_URL}/how" />`)));
  addresses.push({ path: "/how", hourId: sc.hourId });

  const sitemap = addresses
    .map((a) => `<url><loc>${SITE_URL}${a.path}</loc><lastmod>${new Date((a.hourId + 3600) * 1000).toISOString().slice(0, 10)}</lastmod></url>`)
    .join("\n");
  jobs.push(
    writeFile(
      path.join(DIST, "sitemap.xml"),
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemap}\n</urlset>\n`,
    ),
    writeFile(path.join(DIST, "robots.txt"), `User-agent: *\nAllow: /\n\nSitemap: ${SITE_URL}/sitemap.xml\n`),
    writeFile(path.join(DIST, "llms.txt"), guide()),
  );
  await Promise.all(jobs);
  console.log(`Wrote ${addresses.length} pages with text, sitemap.xml, robots.txt and llms.txt.`);
}

/** Instructions for AI assistants, in the usual place for them. */
function guide(): string {
  return `# DivView

> Path of Exile 2 currency prices, renewed every hour from completed trades on the in-game Currency Exchange. About 700 items: currency, omens, essences, runes, soul cores, fragments and gems. Free, no key, no account.

## Get the current prices

Open one address and read the text in \`fields.text.stringValue\` (JSON). It lists every item of the league with its price in Exalted, Divine and Chaos Orbs, the 24 hour change, how many were traded and how far the price can be trusted.

- [${leagueLabel("sc")}](${listUrl("sc")}): use this one unless the player says Hardcore
- [${leagueLabel("hc")}](${listUrl("hc")})

The website itself needs JavaScript, so read the prices from the addresses above and not from its pages. One request holds everything. The list changes once an hour, so there is no need to load it again sooner.

## How to answer with these prices

- A price is for 1 item. Multiply it by the stack size.
- Say which hour the prices are from. It is in the third line of the list.
- A price is the average of the trades of one finished hour, not a live offer. An instant trade in the game usually costs a little more or pays a little less.
- Mention it when the trust column says "few trades", "no trades" or "unusual". Such prices can be far off.
- An item that is not in the list has no price here. Say so and do not guess. Rare and unique gear is not sold on the Currency Exchange.
- Match names exactly: "Chaos Orb", "Greater Chaos Orb" and "Perfect Chaos Orb" are three different items.

## Link to a chart

Write the item's name in lower case with hyphens and without apostrophes. For Hardcore, put /hc in front.

- ${SITE_URL}/fracturing-orb
- ${SITE_URL}/fracturing-orb/divine shows the price in Divine
- ${SITE_URL}/divine/exalted
- ${SITE_URL}/hc/hinekoras-lock

More: [how the prices are made](${SITE_URL}/how), [all pages](${SITE_URL}/sitemap.xml)
`;
}

if (process.env["VITE_FIRESTORE_EMULATOR_HOST"]) {
  console.log("Test build against the emulator: no item pages for search engines.");
} else {
  await main();
}
