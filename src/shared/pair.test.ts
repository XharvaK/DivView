import assert from "node:assert/strict";
import test from "node:test";
import { pickSide } from "./pair.ts";
import { ANCHOR_IDS } from "./types.ts";

const { DIVINE: div, EXALTED: ex, CHAOS: chaos } = ANCHOR_IDS;
const frac = "Fracturing";
const mirror = "Mirror";

test("an orb goes where it was picked", () => {
  assert.deepEqual(pickSide(div, ex, "right", chaos), { item: div, unit: "chaos", flip: false });
  assert.deepEqual(pickSide(div, ex, "left", chaos), { item: chaos, unit: "ex", flip: false });
  assert.deepEqual(pickSide(frac, div, "right", chaos), { item: frac, unit: "chaos", flip: false });
  assert.deepEqual(pickSide(div, frac, "left", chaos), { item: frac, unit: "chaos", flip: true });
  assert.deepEqual(pickSide(div, frac, "right", ex), { item: div, unit: "ex", flip: false });
});

test("picking the orb from the other side turns the pair around", () => {
  assert.deepEqual(pickSide(div, ex, "left", ex), { item: ex, unit: "div", flip: false });
  assert.deepEqual(pickSide(div, ex, "right", div), { item: ex, unit: "div", flip: false });
  // Fracturing in Divine, Divine picked in place of Fracturing: Divine against itself has no price.
  assert.deepEqual(pickSide(frac, div, "left", div), { item: div, unit: null, flip: false });
});

test("any other item opens in its usual orb, whichever side it was picked on", () => {
  for (const side of ["left", "right"] as const) {
    assert.deepEqual(pickSide(div, ex, side, mirror), { item: mirror, unit: null, flip: false });
    assert.deepEqual(pickSide(frac, div, side, mirror), { item: mirror, unit: null, flip: false });
  }
});
