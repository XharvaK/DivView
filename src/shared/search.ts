import type { Unit } from "./units.ts";

export interface Searchable {
  /** Display name. */
  n: string;
  /** Value traded last hour. Breaks ties between equally good names. */
  vDiv: number;
}

export interface Hit<T> {
  item: T;
  /** Set when the visitor asked for a price in a certain orb, as in "mirror ex". */
  unit: Unit | null;
  /** Parts of the name to highlight, as [start, end) positions. */
  marks: ReadonlyArray<readonly [number, number]>;
}

const ORB_WORDS: Readonly<Record<string, Unit>> = {
  div: "div", divs: "div", divine: "div", divines: "div",
  ex: "ex", exs: "ex", exa: "ex", exalt: "ex", exalts: "ex", exalted: "ex",
  chaos: "chaos",
};
const ORB_FULL: Readonly<Record<Unit, string>> = { div: "divine orb", ex: "exalted orb", chaos: "chaos orb" };
/** Shorthand from the game that cannot be worked out from the name. */
const NICKNAMES: Readonly<Record<string, string>> = { gcp: "gemcutters prism" };
const SMALL_WORDS = new Set(["of", "the", "s"]);
const MAX_PAIRS = 3;

interface Word {
  text: string;
  /** Position of every letter of `text` in the original name. */
  at: number[];
}

/** Lower case without accents. Apostrophes vanish, so "jewellers" finds "Jeweller's". */
function wordsOf(name: string): Word[] {
  const out: Word[] = [];
  let cur: Word | null = null;
  for (let i = 0; i < name.length; i++) {
    const c = fold(name[i]!);
    if (c === "'" || c === "’") continue;
    if (!/[a-z0-9]/.test(c)) {
      cur = null;
      continue;
    }
    if (!cur) out.push((cur = { text: "", at: [] }));
    for (const letter of c) {
      cur.text += letter;
      cur.at.push(i);
    }
  }
  return out;
}

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/ı/g, "i");
}

const cache = new Map<string, Word[]>();
function cachedWords(name: string): Word[] {
  let w = cache.get(name);
  if (!w) cache.set(name, (w = wordsOf(name)));
  return w;
}

interface Match {
  /** Lower is better. */
  rank: number;
  marks: Array<readonly [number, number]>;
}

const span = (w: Word, from: number, to: number): readonly [number, number] => [w.at[from]!, w.at[to - 1]! + 1];

const TYPO_RANK = 7;

/**
 * 0: the name starts with these words, 1: has them in this order, 2 and 3: the same with only the
 * beginnings typed, 4: any order, 5: initials, 6: inside a word. So "lock" is Hinekora's Lock first.
 */
function match(words: readonly Word[], tokens: readonly string[]): Match | null {
  const taken = new Set<number>();
  const at: number[] = [];
  for (const t of tokens) {
    // The next word in order first, so that "of" twice does not hit the same word.
    const after = (at.at(-1) ?? -1) + 1;
    let i = words.findIndex((w, k) => k >= after && w.text.startsWith(t));
    if (i < 0) i = words.findIndex((w, k) => !taken.has(k) && w.text.startsWith(t));
    if (i < 0) break;
    taken.add(i);
    at.push(i);
  }
  if (at.length === tokens.length) {
    const marks = at.map((w, k) => span(words[w]!, 0, tokens[k]!.length));
    const whole = at.every((w, k) => words[w]!.text === tokens[k]);
    const inOrder = at.every((w, k) => k === 0 || w > at[k - 1]!);
    const rank = !inOrder ? 4 : (at.every((w, k) => w === k) ? 0 : 1) + (whole ? 0 : 2);
    return { rank, marks };
  }

  if (tokens.length > 1) return null;
  const t = tokens[0]!;
  if (t.length < 2) return null;
  for (const skipSmall of [false, true]) {
    const used = words.filter((w) => !skipSmall || !SMALL_WORDS.has(w.text));
    if (used.map((w) => w.text[0]).join("").startsWith(t)) {
      return { rank: 5, marks: used.slice(0, t.length).map((w) => span(w, 0, 1)) };
    }
  }
  if (t.length < 3) return null;
  for (const w of words) {
    const k = w.text.indexOf(t);
    if (k > 0) return { rank: 6, marks: [span(w, k, k + t.length)] };
  }
  return null;
}

/** Forgives one slip in a word of four letters or more, and two from eight letters on. */
function matchTypo(words: readonly Word[], tokens: readonly string[]): Match | null {
  const marks: Array<readonly [number, number]> = [];
  let slips = 0;
  for (const t of tokens) {
    const allowed = t.length >= 8 ? 2 : t.length >= 4 ? 1 : 0;
    let best: { slips: number; word: Word } | null = null;
    for (const word of words) {
      const s = slipsToPrefix(t, word.text);
      if (s <= allowed && (!best || s < best.slips)) best = { slips: s, word };
    }
    if (!best) return null;
    slips += best.slips;
    marks.push(span(best.word, 0, Math.min(t.length, best.word.text.length)));
  }
  return { rank: TYPO_RANK + slips, marks };
}

/** Wrong, missing, extra or swapped letters between `typed` and the closest beginning of `word`. */
function slipsToPrefix(typed: string, word: string): number {
  const target = word.slice(0, typed.length + 2);
  let before: number[] = [];
  let prev = Array.from({ length: target.length + 1 }, (_, j) => j);
  for (let i = 1; i <= typed.length; i++) {
    const cur = [i];
    for (let j = 1; j <= target.length; j++) {
      const same = typed[i - 1] === target[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + same);
      if (i > 1 && j > 1 && typed[i - 1] === target[j - 2] && typed[i - 2] === target[j - 1]) {
        cur[j] = Math.min(cur[j]!, before[j - 2]! + 1);
      }
    }
    before = prev;
    prev = cur;
  }
  return Math.min(...prev);
}

function find<T extends Searchable>(items: readonly T[], text: string, isPinned: (item: T) => boolean): Array<Hit<T> & { rank: number }> {
  const typed = wordsOf(text).map((w) => w.text);
  if (typed.length === 0) return [];
  const tokens = typed.length === 1 && NICKNAMES[typed[0]!] ? NICKNAMES[typed[0]!]!.split(" ") : typed;
  const run = (how: typeof match): Array<Hit<T> & { rank: number }> =>
    items.flatMap((item) => {
      const m = how(cachedWords(item.n), tokens);
      return m ? [{ item, unit: null, ...m }] : [];
    });
  let hits = run(match);
  if (hits.length === 0) hits = run(matchTypo);
  return hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(isPinned(b.item)) - Number(isPinned(a.item)) ||
      b.item.vDiv - a.item.vDiv ||
      a.item.n.localeCompare(b.item.n),
  );
}

/**
 * Items for what was typed, best first. Understands beginnings of words in any order ("per ex"),
 * initials ("ool"), small typing mistakes ("hinekroa"), and a price in a certain orb ("mirror ex",
 * "div/chaos", "omen of light in ex"). `isPinned` puts favourites first among equally good names.
 */
export function searchItems<T extends Searchable>(
  items: readonly T[],
  query: string,
  isPinned: (item: T) => boolean = () => false,
): Array<Hit<T>> {
  const strip = ({ item, unit, marks }: Hit<T>): Hit<T> => ({ item, unit, marks });
  const split = /^(.*\S)(?:\s*[/>:]\s*|\s+(?:in|to)\s+)(\S*)$/i.exec(query.trim()) ?? /^(.*\S)\s+(\S+)$/.exec(query.trim());
  const pairs: Array<Hit<T>> = [];
  const unit = split ? ORB_WORDS[fold(split[2]!)] : undefined;
  if (split && unit) {
    // "ex div" means the Exalted Orb, not everything that starts with "ex".
    const left = ORB_WORDS[fold(split[1]!)];
    const from = find(items, left ? ORB_FULL[left] : split[1]!, isPinned);
    for (const hit of from) {
      if (pairs.length === MAX_PAIRS || (left && pairs.length > 0)) break;
      if (hit.item.n.toLowerCase() !== ORB_FULL[unit]) pairs.push({ ...hit, unit });
    }
  }
  const byName = find(items, query, isPinned);
  // A real name wins over a guess: "omen ex" finds Omens of Exaltation first.
  const exact = byName.filter((h) => h.rank < TYPO_RANK);
  const named = new Set(exact.map((h) => h.item));
  const all = exact.length > 0 ? [...exact, ...pairs.filter((h) => !named.has(h.item))] : pairs.length > 0 ? pairs : byName;
  return all.map(strip);
}
