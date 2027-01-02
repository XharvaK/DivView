import assert from "node:assert/strict";
import test from "node:test";
import { isOutdated, isVersioned } from "./version.ts";

const DEPLOYED = ["assets/index-B.js", "assets/item-B.js", "assets/live-B.js", "assets/live-B.css"];

test("a page is outdated once one of its files is gone", () => {
  assert.equal(isOutdated(["assets/item-B.js", "assets/live-B.js", "assets/live-B.css"], DEPLOYED), false);
  assert.equal(isOutdated(["assets/item-B.js", "assets/live-B.js", "assets/live-A.css"], DEPLOYED), true);
  assert.equal(isOutdated(["assets/item-A.js", "assets/live-B.js", "assets/live-B.css"], DEPLOYED), true);
});

test("an answer that is no list of files never counts as a new version", () => {
  const own = ["assets/item-A.js"];
  for (const answer of [null, undefined, "<!doctype html>", {}, []]) assert.equal(isOutdated(own, answer), false);
  // The dev server has no versioned files.
  assert.equal(isOutdated([], DEPLOYED), false);
});

test("only scripts and styles make a version", () => {
  assert.equal(isVersioned("assets/live-B_fRmEVU.js"), true);
  assert.equal(isVersioned("assets/live-By2FU3ie.css"), true);
  assert.equal(isVersioned("assets/stix-two-text-latin-400-normal-BkaA_MYg.woff2"), false);
  assert.equal(isVersioned("index.html"), false);
  assert.equal(isVersioned("history/a/2026-12/b.json"), false);
});
