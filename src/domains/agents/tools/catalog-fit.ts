import { FILLER, isNumber, searchWords } from "./catalog-query";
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
export function paired(left: readonly string[], right: readonly string[], fits: (l: string, r: string) => boolean): number {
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

/** A word long enough, or in a script compact enough, to point at a wine by itself. A number never does. */
export const carries = (word: string) => !FILLER.has(word) && !isNumber(word) && (word.length >= 3 || !/^[a-z]+$/.test(word));

const within = (small: ReadonlySet<string>, large: ReadonlySet<string>) => [...small].every((word) => large.has(word));
const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && within(a, b);

/** A wine's two name forms, as word sets: the wine name alone, and producer plus wine name. */
export type Forms = { wine: ReadonlySet<string>; full: ReadonlySet<string> };

export const formsOf = (row: CatalogEntryRow): Forms => ({
  wine: new Set(searchWords(row.wineName)), full: new Set(searchWords(`${row.producerName} ${row.wineName}`)),
});

/**
 * A row the query could mean under some reading: the query words are all in
 * one of its forms, or one of its forms is all in the query words. Typed
 * words that are not part of a name (a size, a year, "bottles") can only ever
 * add rivals here, never remove one. A form with no word in it ("-") is in
 * every query, so such a wine is a rival of every query: fails closed.
 */
export const rivals = (query: ReadonlySet<string>, forms: Forms) =>
  query.size > 0 && [forms.wine, forms.full].some((form) => within(query, form) || within(form, query));

/**
 * The query words are one of the row's forms, word for word. A wine name with
 * no word in it is never named: the producer alone never names the wine.
 */
export const names = (query: ReadonlySet<string>, forms: Forms) =>
  forms.wine.size > 0 && (same(query, forms.wine) || same(query, forms.full));

/** Every query word takes a name word of its own, loosely (the start of a word or a spelling slip). */
export const covers = (query: readonly string[], forms: Forms) => query.length > 0 && paired(query, [...forms.full], loose) === query.length;
