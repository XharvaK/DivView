import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { searchItems } from "./search.ts";

const names = Object.values(JSON.parse(readFileSync("data/items.json", "utf8")) as Record<string, { name?: string; n?: string }>)
  .map((x) => x.name ?? x.n ?? "")
  .filter(Boolean);
const VOLUME: Record<string, number> = { "Divine Orb": 900, "Chaos Orb": 900, "Mirror of Kalandra": 500, "Omen of Light": 400, "Exalted Orb": 300 };
const items = [...new Set(names)].map((n) => ({ n, vDiv: VOLUME[n] ?? 1 }));
const top = (q: string, pin?: string): string => {
  const h = searchItems(items, q, (it) => it.n === pin)[0];
  return h ? h.item.n + (h.unit ? ` in ${h.unit}` : "") : "nothing";
};

test("finds items by the beginnings of their words", () => {
  assert.equal(top("div"), "Divine Orb");
  assert.equal(top("ex"), "Exalted Orb");
  assert.equal(top("chaos"), "Chaos Orb");
  assert.equal(top("per ex"), "Perfect Exalted Orb");
  assert.equal(top("ex per"), "Perfect Exalted Orb");
  assert.equal(top("light omen"), "Omen of Light");
  assert.equal(top("lock"), "Hinekora's Lock");
});

test("does not care about apostrophes, accents, case or the Turkish i", () => {
  assert.equal(top("perfect jewellers"), "Perfect Jeweller's Orb");
  assert.equal(top("HINEKORA'S"), "Hinekora's Lock");
  assert.equal(top("DİVİNE"), "Divine Orb");
  assert.equal(top("dıvıne"), "Divine Orb");
});

test("understands initials and nicknames", () => {
  assert.equal(top("ool"), "Omen of Light");
  assert.equal(top("mok"), "Mirror of Kalandra");
  assert.equal(top("gcp"), "Gemcutter's Prism");
});

test("forgives typing mistakes only when nothing else fits", () => {
  assert.equal(top("hinekroa"), "Hinekora's Lock");
  assert.equal(top("mirorr"), "Mirror of Kalandra");
  assert.equal(top("divnie"), "Divine Orb");
  assert.equal(top("jeweler perfect"), "Perfect Jeweller's Orb");
  assert.equal(top("xqzw"), "nothing");
});

test("reads a wanted orb", () => {
  assert.equal(top("mirror ex"), "Mirror of Kalandra in ex");
  assert.equal(top("div chaos"), "Divine Orb in chaos");
  assert.equal(top("div/ex"), "Divine Orb in ex");
  assert.equal(top("ex div"), "Exalted Orb in div");
  assert.equal(top("omen of light in exalted"), "Omen of Light in ex");
  assert.equal(top("perfect ex"), "Perfect Exalted Orb");
  assert.equal(searchItems(items, "div div").some((h) => h.unit === "div" && h.item.n === "Divine Orb"), false);
});

test("a favourite comes first among equally good names", () => {
  assert.equal(top("omen"), "Omen of Light");
  assert.equal(top("omen", "Omen of Whittling"), "Omen of Whittling");
});

test("marks the letters that were typed", () => {
  const cut = (q: string): string[] => {
    const h = searchItems(items, q)[0]!;
    return h.marks.map(([a, b]) => h.item.n.slice(a, b));
  };
  assert.deepEqual(cut("per ex"), ["Per", "Ex"]);
  assert.deepEqual(cut("ool"), ["O", "o", "L"]);
  assert.deepEqual(cut("hinekoras"), ["Hinekora's"]);
});

test("every item can be found by its full name", () => {
  for (const it of items) assert.equal(searchItems(items, it.n).some((h) => h.item === it && h.unit === null), true, it.n);
});
