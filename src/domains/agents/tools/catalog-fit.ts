import { FILLER, isNumber, type Reading } from "./catalog-query";
import type { CatalogEntryRow } from "./ports";

/** Edits between two words, a swap of neighbours counted once; stops caring past `limit`. */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + substitution);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, twoBack[j - 2] + 1);
      current.push(best);
    }
    twoBack = previous;
    previous = current;
  }
  return previous[b.length];
}

/** A spelling slip is allowed only in a word long enough to stay recognisable. */
const slipAllowance = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

/** The whole word, the start of it (three letters or more), or a spelling slip away. Numbers and filler only ever match whole. */
export function loose(queryWord: string, nameWord: string): boolean {
  if (queryWord === nameWord) return true;
  if (isNumber(nameWord) || isNumber(queryWord) || FILLER.has(queryWord)) return false;
  if (queryWord.length >= 3 && nameWord.startsWith(queryWord)) return true;
  const allowance = slipAllowance(queryWord);
  return allowance > 0 && editDistance(queryWord, nameWord, allowance) <= allowance;
}

/**
 * How many of `left` can each take a word of `right` of its own (a maximum
 * matching). One name word serves one query word, so "blanc de blancs" does
 * not match a name that says "blancs" once.
 */
function paired(left: readonly string[], right: readonly string[], fits: (l: string, r: string) => boolean): number {
  const known = new Map<string, boolean[]>();
  const rowOf = (word: string) => {
    let found = known.get(word);
    if (!found) known.set(word, found = right.map((other) => fits(word, other)));
    return found;
  };
  const rows = left.map(rowOf);
  const owner = new Array<number>(right.length).fill(-1);
  const place = (index: number, tried: boolean[]): boolean => {
    for (let other = 0; other < right.length; other += 1) {
      if (tried[other] || !rows[index][other]) continue;
      tried[other] = true;
      if (owner[other] === -1 || place(owner[other], tried)) {
        owner[other] = index;
        return true;
      }
    }
    return false;
  };
  let placed = 0;
  for (let index = 0; index < rows.length; index += 1) if (place(index, new Array<boolean>(right.length).fill(false))) placed += 1;
  return placed;
}

const sameWords = (a: readonly string[], b: readonly string[]) => {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((word, index) => word === right[index]);
};

/** A word long enough, or in a script compact enough, to point at a wine by itself. A number never does. */
const carries = (word: string) => !FILLER.has(word) && !isNumber(word) && (word.length >= 3 || !/^[a-z]+$/.test(word));

/** A wine's words: the wine name alone, and producer plus wine name. Either one, whole, names the wine. */
export type RowWords = { wine: string[]; full: string[] };

/** How one reading of a query stands against one row. */
export type Fit = { equal: boolean; exact: boolean; close: boolean; named: boolean; candidate: boolean; agreement: number };

/**
 * - equal: the name words are, one for one, the wine-name words or the
 *   producer-plus-wine-name words, whatever the details. A wine name with
 *   no word in it is never equal.
 * - exact: the name words are, one for one, the wine-name words or the
 *   producer-plus-wine-name words, and every detail agrees, each field given
 *   once. Nothing typed is left over.
 * - close: every typed word takes a name word of its own, loosely (the start
 *   of a word or a spelling slip), and every detail agrees, each field once.
 * - named: the typed words cover the wine name or the full name, loosely,
 *   whatever the details and whatever else was typed.
 * - candidate: some word that carries meaning points at the row.
 * - agreement: words that point at the row plus details that agree.
 */
export function fitRow(reading: Reading, row: CatalogEntryRow, words: RowWords): Fit {
  const { names, details } = reading;
  const detailsAgree = !reading.clash && details.every((detail) => detail.agrees(row));
  // A wine name with no word in it ("-") is never typed in full, so the producer alone never equals the wine.
  const equal = names.length > 0 && words.wine.length > 0 && (sameWords(names, words.wine) || sameWords(names, words.full));
  const close = detailsAgree && names.length > 0 && paired(names, words.full, loose) === names.length;
  const covers = (target: readonly string[]) => target.length > 0 && paired(target, names, (nameWord, typed) => loose(typed, nameWord)) === target.length;
  const meaningful = names.filter((word) => !FILLER.has(word));
  return {
    equal,
    exact: equal && detailsAgree,
    close,
    named: covers(words.wine) || covers(words.full),
    candidate: meaningful.some((word) => carries(word) && words.full.some((nameWord) => loose(word, nameWord))),
    agreement: paired(meaningful, words.full, loose) + details.filter((detail) => detail.agrees(row)).length,
  };
}
