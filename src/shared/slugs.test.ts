import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ITEMS_OUT_PATH } from "../collector/config.ts";
import { buildSlugMap, slugifyName } from "./slugs.ts";

const URL_SAFE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

test("slugifyName produces clean lowercase hyphenated slugs", () => {
  assert.equal(slugifyName("Fracturing Orb"), "fracturing-orb");
  assert.equal(slugifyName("Hinekora's Lock"), "hinekoras-lock");
  assert.equal(slugifyName("Divine Orb"), "divine-orb");
  assert.equal(slugifyName("Chaos Orb"), "chaos-orb");
  assert.equal(slugifyName("Exalted Orb"), "exalted-orb");
  assert.equal(slugifyName("Uncut Skill Gem (Level 1)"), "uncut-skill-gem-level-1");
});

test("buildSlugMap gives every item in data/items.json a unique URL-safe slug", async () => {
  const itemsMeta = JSON.parse(await readFile(ITEMS_OUT_PATH, "utf8")) as Record<
    string,
    { name: string }
  >;
  const map = buildSlugMap(itemsMeta);
  const ids = Object.keys(itemsMeta);
  assert.equal(Object.keys(map).length, ids.length);

  const seen = new Set<string>();
  for (const id of ids) {
    const slug = map[id];
    assert.ok(slug !== undefined && slug.length > 0, `Missing slug for ${id}`);
    assert.match(slug, URL_SAFE_SLUG, `Invalid slug ${slug} for ${id}`);
    assert.equal(seen.has(slug), false, `Duplicate slug ${slug} for ${id}`);
    seen.add(slug);
  }

  assert.equal(map["Metadata/Items/Currency/CurrencyFractureRare"], "fracturing-orb");
  assert.equal(map["Metadata/Items/Currency/CurrencyModValues"], "divine-orb");
  assert.equal(map["Metadata/Items/Currency/CurrencyRerollRare"], "chaos-orb");
  assert.equal(map["Metadata/Items/Currency/CurrencyAddModToRare"], "exalted-orb");

  // Duplicate display names must receive distinct, readable slugs.
  const extractBench = map["Metadata/Items/Currency/CurrencyIncursionExtractAllSocketablesBench"];
  const extractCurr = map["Metadata/Items/Currency/CurrencyIncursionExtractAllSocketablesCurrency"];
  assert.ok(extractBench && extractCurr && extractBench !== extractCurr);
});
