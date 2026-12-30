import assert from "node:assert/strict";
import { test } from "node:test";
import { hourText, plainChange, plainPrice, priceListText, type ListedItem, type ListedPrices } from "./price-list.ts";
import { ANCHOR_IDS } from "./types.ts";

const quote = (p: number): { p: number; c24: number; vDiv: number } => ({ p, c24: 0, vDiv: 1000 });
const item = (n: string, over: Partial<ListedItem>): ListedItem => ({
  id: `test/${n}`, n, cat: 3, pEx: 1, pDiv: 0.0027, pC: 0.05, c24: 0, anc: "e", u: 5, t: "s", ...over,
});
const data = (items: ListedItem[], league = "Conquerors of Wraeclast"): ListedPrices => ({
  hourId: Date.UTC(2026, 11, 28, 23) / 1000,
  league,
  anchors: { divEx: quote(371.11), chaosEx: quote(19.695), divC: quote(19.71) },
  items,
});
const rows = (text: string): string[] => text.split("\n").filter((l) => l.includes("|") && !l.startsWith("Item|"));

test("prices keep the digits that matter and never turn into 1e-7", () => {
  assert.equal(plainPrice(1117954.4), "1117954");
  assert.equal(plainPrice(371.11), "371.1");
  assert.equal(plainPrice(19.695, 3), "19.7");
  assert.equal(plainPrice(371.11, 3), "371");
  assert.equal(plainPrice(100), "100");
  assert.equal(plainPrice(20), "20");
  assert.equal(plainPrice(1), "1");
  assert.equal(plainPrice(0.0507469), "0.0507");
  assert.equal(plainPrice(0.0000001234), "0.000000123");
  assert.equal(plainPrice(999.96), "1000");
  assert.equal(plainPrice(null), "?");
  assert.equal(plainPrice(0), "?");
});

test("changes carry their sign, and nothing is ever minus zero", () => {
  assert.deepEqual([12.4, -50, -0.3, 0, null].map(plainChange), ["+12%", "-50%", "0%", "0%", "?"]);
});

test("the hour before midnight ends at 00:00", () => {
  assert.equal(hourText(Date.UTC(2026, 11, 28, 23) / 1000), "2026-12-28 23:00 to 00:00 UTC");
});

test("the dearest item of a category comes first, with its trust in words", () => {
  const text = priceListText(
    data([
      item("Cheap Rune", { pEx: 0.5, c24: -50, t: "t" }),
      item("Dear Rune", { pEx: 19.695, pDiv: 0.050747, pC: 1, c24: 2, u: 11, t: "t" }),
      item("Old Rune", { pEx: 3, t: "g", age: 5, u: 0, c24: 80 }),
      item("Odd Rune", { pEx: 9, un: 1 }),
      item("Some Orb", { cat: 0 }),
    ]),
  );
  const runes = rows(text.slice(text.indexOf("## Runes")));
  assert.deepEqual(runes, [
    "Dear Rune|19.7|0.0507|1|+2%|few",
    "Odd Rune|9|0.0027|0.05|0%|unusual",
    "Old Rune|3|0.0027|0.05|?|none 5h",
    "Cheap Rune|0.5|0.0027|0.05|-50%|few",
  ]);
  assert.ok(text.indexOf("## Currency") < text.indexOf("## Runes"));
  assert.ok(!text.includes("## Gems"), "empty categories are left out");
});

test("every item is listed once, also one of an unknown category", () => {
  const items = [0, 1, 2, 3, 4, 5, 6, 9].map((cat) => item(`Item ${cat}`, { cat }));
  assert.equal(rows(priceListText(data(items))).length, items.length);
});

test("Divine in Chaos uses their own market, as on the website", () => {
  const text = priceListText(data([item("Divine Orb", { id: ANCHOR_IDS.DIVINE, cat: 0, pEx: 371.11, pDiv: 1, pC: 18.84 })]));
  assert.ok(text.includes("Divine Orb|371|1|19.7|"));
});

test("says which league it is", () => {
  assert.ok(priceListText(data([])).includes("(Softcore)"));
  assert.ok(priceListText(data([], "HC Conquerors of Wraeclast")).includes("(Hardcore)"));
});

test("700 items stay below the length at which many assistants stop reading", () => {
  const items = Array.from({ length: 700 }, (_, i) =>
    item(`Quite Ordinary Rune ${i}`, { cat: i % 6, pEx: 12.34 + i, pDiv: 0.03321, pC: 0.6262, c24: -12, u: 4321, t: "t" }),
  );
  assert.ok(JSON.stringify(priceListText(data(items))).length < 39_000);
});

test("price list explains separate markets and sorts Divine rows by shown Divine price", () => {
  const text = priceListText(
    data([
      item("Arbiter Key", {
        cat: 4,
        pEx: 6887,
        pDiv: 19.2,
        pC: 390,
        anc: "d",
        dm: 7,
        m: [[19.2, 0, 100, 2], [390, 0, 50, 2], [6887, 0, 10, 1]],
      }),
      item("Omen of Light", {
        cat: 4,
        pEx: 6000,
        pDiv: 22.6,
        pC: 450,
        anc: "d",
        dm: 7,
        m: [[22.6, 0, 100, 2], [450, 0, 50, 2], [6000, 0, 10, 1]],
      }),
    ]),
  );
  assert.ok(
    text.includes(
      "The Exalted, Divine and Chaos prices can come from different markets, so they do not have to match each other at the main rates.",
    ),
  );
  const frags = rows(text.slice(text.indexOf("## Fragments")));
  assert.equal(frags[0]?.startsWith("Omen of Light|"), true);
  assert.equal(frags[1]?.startsWith("Arbiter Key|"), true);
});
