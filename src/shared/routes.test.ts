import assert from "node:assert/strict";
import test from "node:test";
import { canonicalPath, homePath, pageTitle, pairPath, parseItemRoute, unitFromSlug } from "./routes.ts";

test("homePath returns / or /hc", () => {
  assert.equal(homePath("sc"), "/");
  assert.equal(homePath("hc"), "/hc");
});

test("unitFromSlug recognizes short and full orb slugs", () => {
  assert.equal(unitFromSlug("divine"), "div");
  assert.equal(unitFromSlug("divine-orb"), "div");
  assert.equal(unitFromSlug("div"), "div");
  assert.equal(unitFromSlug("exalted"), "ex");
  assert.equal(unitFromSlug("exalted-orb"), "ex");
  assert.equal(unitFromSlug("ex"), "ex");
  assert.equal(unitFromSlug("chaos"), "chaos");
  assert.equal(unitFromSlug("chaos-orb"), "chaos");
  assert.equal(unitFromSlug("fracturing-orb"), null);
});

test("pairPath builds clean orb pair URLs", () => {
  assert.equal(pairPath({ itemSlug: "divine-orb", unit: "chaos", flip: false, league: "sc" }), "/divine/chaos");
  assert.equal(pairPath({ itemSlug: "divine-orb", unit: "chaos", flip: true, league: "sc" }), "/chaos/divine");
  assert.equal(pairPath({ itemSlug: "divine-orb", unit: "ex", flip: false, league: "sc" }), "/divine/exalted");
  assert.equal(pairPath({ itemSlug: "divine-orb", unit: "ex", flip: true, league: "sc" }), "/exalted/divine");
  assert.equal(pairPath({ itemSlug: "chaos-orb", unit: "div", flip: false, league: "hc" }), "/hc/chaos/divine");
});

test("pairPath builds clean non-orb item URLs", () => {
  assert.equal(
    pairPath({ itemSlug: "fracturing-orb", unit: "div", defaultUnit: "div", flip: false, league: "sc" }),
    "/fracturing-orb",
  );
  assert.equal(
    pairPath({ itemSlug: "fracturing-orb", unit: "ex", defaultUnit: "div", flip: false, league: "sc" }),
    "/fracturing-orb/exalted",
  );
  assert.equal(
    pairPath({ itemSlug: "fracturing-orb", unit: "div", defaultUnit: "div", flip: true, league: "sc" }),
    "/divine/fracturing-orb",
  );
  assert.equal(
    pairPath({ itemSlug: "fracturing-orb", unit: "div", defaultUnit: "div", flip: true, league: "hc" }),
    "/hc/divine/fracturing-orb",
  );
});

test("pairPath appends only non-default interval and log params", () => {
  assert.equal(
    pairPath({ itemSlug: "divine-orb", unit: "ex", flip: false, league: "sc", interval: "1h", log: false }),
    "/divine/exalted",
  );
  assert.equal(
    pairPath({ itemSlug: "divine-orb", unit: "ex", flip: false, league: "sc", interval: "4h", log: true }),
    "/divine/exalted?i=4h&log=1",
  );
});

test("parseItemRoute handles legacy /item.html links", () => {
  const r = parseItemRoute("/item.html", "?item=divine-orb&unit=chaos&flip=1");
  assert.deepEqual(r, {
    league: "sc",
    wanted: "divine-orb",
    unit: "chaos",
    flip: true,
    interval: "1h",
    showLog: false,
    invalidPath: false,
  });
  assert.equal(
    pairPath({ itemSlug: r.wanted, unit: r.unit!, flip: r.flip, league: r.league, interval: r.interval, log: r.showLog }),
    "/chaos/divine",
  );
});

test("parseItemRoute handles clean paths, orb aliases, and invalid paths", () => {
  assert.deepEqual(parseItemRoute("/divine-orb", ""), {
    league: "sc",
    wanted: "divine-orb",
    unit: null,
    flip: false,
    interval: "1h",
    showLog: false,
    invalidPath: false,
  });
  assert.deepEqual(parseItemRoute("/chaos-orb/divine-orb", ""), {
    league: "sc",
    wanted: "chaos-orb",
    unit: "div",
    flip: false,
    interval: "1h",
    showLog: false,
    invalidPath: false,
  });
  assert.deepEqual(parseItemRoute("/hc/divine/fracturing-orb", "?i=1d&log=1"), {
    league: "hc",
    wanted: "fracturing-orb",
    unit: "div",
    flip: true,
    interval: "1d",
    showLog: true,
    invalidPath: false,
  });
  assert.deepEqual(parseItemRoute("/fracturing-orb/exalted", ""), {
    league: "sc",
    wanted: "fracturing-orb",
    unit: "ex",
    flip: false,
    interval: "1h",
    showLog: false,
    invalidPath: false,
  });
  assert.equal(parseItemRoute("/divine/divine", "").invalidPath, true);
  assert.equal(parseItemRoute("/a/b/c", "").invalidPath, true);
  assert.equal(parseItemRoute("/foo/bar", "").invalidPath, true);
});

test("search engines get one address per item, and one per pair for the orbs", () => {
  assert.equal(canonicalPath("fracturing-orb", "chaos", "sc"), "/fracturing-orb");
  assert.equal(canonicalPath("fracturing-orb", "ex", "hc"), "/hc/fracturing-orb");
  assert.equal(canonicalPath("divine-orb", "chaos", "sc"), "/divine/chaos");
  assert.equal(canonicalPath("exalted-orb", "div", "hc"), "/hc/exalted/divine");
});

test("a canonical address opens the item it was made for", () => {
  for (const [slug, unit] of [["fracturing-orb", null], ["divine-orb", "chaos"], ["exalted-orb", "div"]] as const) {
    const r = parseItemRoute(canonicalPath(slug, unit ?? "ex", "hc"), "");
    assert.deepEqual([r.wanted, r.unit, r.flip, r.league, r.invalidPath], [slug, unit, false, "hc", false]);
  }
});

test("titles start with the item", () => {
  assert.equal(pageTitle("fracturing-orb", "Fracturing Orb", "ex", "sc"), "Fracturing Orb price · PoE2 · DivView");
  assert.equal(pageTitle("divine-orb", "Divine Orb", "ex", "hc"), "Divine Orb to Exalted price · PoE2 Hardcore · DivView");
});
