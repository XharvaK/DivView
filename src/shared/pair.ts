import { ANCHOR_IDS } from "./types.ts";
import type { Unit } from "./units.ts";

export type Side = "left" | "right";

/** What an item page shows: `item` on the left and the orb on the right, or turned around with `flip`. */
export interface Pair {
  item: string;
  /** null: the orb this item is usually priced in. */
  unit: Unit | null;
  flip: boolean;
}

export function orbOf(id: string): Unit | null {
  if (id === ANCHOR_IDS.EXALTED) return "ex";
  if (id === ANCHOR_IDS.DIVINE) return "div";
  return id === ANCHOR_IDS.CHAOS ? "chaos" : null;
}

const alone = (item: string): Pair => ({ item, unit: null, flip: false });

/** One of the two is always an orb, because items only have prices in orbs. */
function pairOf(left: string, right: string): Pair {
  const unit = orbOf(right);
  return unit ? { item: left, unit, flip: false } : { item: right, unit: orbOf(left), flip: true };
}

/**
 * The pair after something was picked on one side. An orb goes exactly where it was picked. Any other
 * item opens the way it always does, because it can only be priced in an orb.
 */
export function pickSide(left: string, right: string, side: Side, picked: string): Pair {
  if (!orbOf(picked)) return alone(picked);
  const [replaced, other] = side === "left" ? [left, right] : [right, left];
  if (picked === other) return orbOf(replaced) ? pairOf(right, left) : alone(picked);
  return side === "left" ? pairOf(picked, other) : pairOf(other, picked);
}
