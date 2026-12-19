import { FILLER, isNumber, searchWords } from "./catalog-query";
import { wineLabel } from "./labels";
import type { CatalogEntryRow } from "./ports";

/**
 * Edits between two words, a swap of neighbours counted once; stops caring past `limit`. Once two rows in a
 * row are all past `limit`, no later cell can come back under it (each cell builds on the row above or the
 * one before that), so the answer is past `limit` and the rest is not computed.
 */
function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let twoBack: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  let previousLow = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let low = i;
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + substitution);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, twoBack[j - 2] + 1);
      current.push(best);
      if (best < low) low = best;
    }
    if (low > limit && previousLow > limit) return limit + 1;
    twoBack = previous;
    previous = current;
    previousLow = low;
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

/** The size of a maximum matching: `adjacency[i]` lists, in order, the right-hand words left word `i` may take. */
function matched(adjacency: readonly (readonly number[])[], rightSize: number): number {
  const owner = new Array<number>(rightSize).fill(-1);
  const place = (index: number, tried: boolean[]): boolean => {
    for (const other of adjacency[index]) {
      if (tried[other]) continue;
      tried[other] = true;
      if (owner[other] === -1 || place(owner[other], tried)) {
        owner[other] = index;
        return true;
      }
    }
    return false;
  };
  let placed = 0;
  for (let index = 0; index < adjacency.length; index += 1) if (place(index, new Array<boolean>(rightSize).fill(false))) placed += 1;
  return placed;
}

/**
 * How many of `left` can each take a word of `right` of its own (a maximum
 * matching). One name word serves one query word, so "blanc de blancs" does
 * not match a name that says "blancs" once.
 */
export function paired(left: readonly string[], right: readonly string[], fits: (l: string, r: string) => boolean): number {
  const known = new Map<string, number[]>();
  const adjacency = left.map((word) => {
    let found = known.get(word);
    if (!found) known.set(word, found = right.flatMap((other, index) => (fits(word, other) ? [index] : [])));
    return found;
  });
  return matched(adjacency, right.length);
}

/** `paired`, with the query words that fit each name word found by `fitting` instead of trying every pair. */
export function pairedFitting(left: readonly string[], right: readonly string[], fitting: Fitting): number {
  const at = new Map<string, number[]>();
  left.forEach((word, index) => at.set(word, [...(at.get(word) ?? []), index]));
  const adjacency: number[][] = left.map(() => []);
  right.forEach((nameWord, other) => {
    for (const word of fitting(nameWord)) for (const index of at.get(word) ?? []) adjacency[index].push(other);
  });
  return matched(adjacency, right.length);
}

/** A word long enough, or in a script compact enough, to point at a wine by itself. A number never does. */
export const carries = (word: string) => !FILLER.has(word) && !isNumber(word) && (word.length >= 3 || !/^[a-z]+$/.test(word));

const within = (small: ReadonlySet<string>, large: ReadonlySet<string>) => [...small].every((word) => large.has(word));

/** A wine's two name forms, as word sets: the wine name alone, and producer plus wine name. */
export type Forms = { wine: ReadonlySet<string>; full: ReadonlySet<string> };

export const formsOf = (row: CatalogEntryRow): Forms => ({
  wine: new Set(searchWords(row.wineName)), full: new Set(searchWords(`${row.producerName} ${row.wineName}`)),
});

/**
 * A row the query could mean, as far as its words show: the query words are
 * all in one of its forms, or one of its forms is all in the query words.
 * Rivals only rank candidates (see `searchCatalog`); a name spelled another
 * way is no rival, which is why no answer claims to be the only fit. A form
 * with no word in it ("-") is in every query, so such a wine is a rival of
 * every query.
 */
export const rivals = (query: ReadonlySet<string>, forms: Forms) =>
  query.size > 0 && [forms.wine, forms.full].some((form) => within(query, form) || within(form, query));

/** Every query word takes a name word of its own, loosely (the start of a word or a spelling slip). */
export const covers = (query: readonly string[], forms: Forms, fitting: Fitting = fittingFor(query)) =>
  query.length > 0 && query.length <= forms.full.size && pairedFitting(query, [...forms.full], fitting) === query.length;

/** The query words a name word fits, each as `loose` decides. */
export type Fitting = (nameWord: string) => ReadonlySet<string>;

/** Query words this long or longer are compared with each name word of a near length; shorter ones are indexed. */
const COMPARED_FROM = 18;

/** The word and every word made from it by deleting up to `most` characters. */
function deletions(word: string, most: number): Set<string> {
  const all = new Set([word]);
  let layer = [word];
  for (let round = 0; round < most; round += 1) {
    const next: string[] = [];
    for (const from of layer) {
      for (let at = 0; at < from.length; at += 1) {
        const variant = from.slice(0, at) + from.slice(at + 1);
        if (!all.has(variant)) {
          all.add(variant);
          next.push(variant);
        }
      }
    }
    layer = next;
  }
  return all;
}

function addTo(map: Map<string | number, string[]>, key: string | number, word: string) {
  const list = map.get(key);
  if (list) list.push(word);
  else map.set(key, [word]);
}

/**
 * `loose` for one query against a whole catalog, without trying every pair of
 * words: a long query against a catalog of long names would otherwise compare
 * hundreds of thousands of pairs per search. The same answers as `loose`:
 * - the whole word: a set;
 * - the start of a name word: the query words by their text, looked up with
 *   the name word's start at each query word length;
 * - a spelling slip of up to `allowance` edits: two words that far apart
 *   become the same word after at most `allowance` deletions from each (a
 *   change, an addition or a swap of neighbours costs at most one deletion a
 *   side), so the query words are indexed by their deletions, each name word's
 *   deletions are looked up, and every hit is checked with `editDistance`.
 *   A query word of `COMPARED_FROM` characters or more is instead compared with
 *   every name word whose length is within its allowance.
 * Each name word is answered once per search.
 */
export function fittingFor(queryWords: readonly string[]): Fitting {
  const whole = new Set(queryWords);
  const byStart = new Map<string | number, string[]>();
  const startLengths = new Set<number>();
  const byDeletion = new Map<string | number, string[]>();
  const byLength = new Map<string | number, string[]>();
  for (const word of whole) {
    if (isNumber(word) || FILLER.has(word)) continue;
    if (word.length >= 3) {
      addTo(byStart, word, word);
      startLengths.add(word.length);
    }
    const allowance = slipAllowance(word);
    if (allowance === 0) continue;
    if (word.length >= COMPARED_FROM) addTo(byLength, word.length, word);
    else for (const variant of deletions(word, allowance)) addTo(byDeletion, variant, word);
  }
  const known = new Map<string, Set<string>>();
  return (nameWord) => {
    const seen = known.get(nameWord);
    if (seen) return seen;
    const found = new Set<string>(whole.has(nameWord) ? [nameWord] : []);
    if (!isNumber(nameWord)) {
      for (const length of startLengths) if (length <= nameWord.length) for (const word of byStart.get(nameWord.slice(0, length)) ?? []) found.add(word);
      const slip = (word: string) => {
        if (!found.has(word) && editDistance(word, nameWord, slipAllowance(word)) <= slipAllowance(word)) found.add(word);
      };
      // An indexed word is under COMPARED_FROM characters, so a name word within two edits of one is at most one longer.
      if (byDeletion.size > 0 && nameWord.length <= COMPARED_FROM + 1) {
        for (const variant of deletions(nameWord, 2)) for (const word of byDeletion.get(variant) ?? []) slip(word);
      }
      for (let length = nameWord.length - 2; length <= nameWord.length + 2; length += 1) for (const word of byLength.get(length) ?? []) slip(word);
    }
    known.set(nameWord, found);
    return found;
  };
}

/** A release's recorded vintage: a year, "NV", or "unknown" when the catalog holds none. */
export type Vintage = number | "NV" | "unknown";
export const vintageOf = (row: CatalogEntryRow): Vintage =>
  row.vintageKind === "year" && row.vintageYear !== null ? row.vintageYear : row.vintageKind === "non_vintage" ? "NV" : "unknown";

/** The size, vintage and package the person gave, each in its own field. */
export type CatalogFields = { volumeMl?: number; vintage?: number | "NV"; packageKind?: string };

/**
 * The given vintage against the release's recorded one. A release with no
 * vintage recorded may be the vintage given, so it agrees: an unknown vintage
 * never counts against a row on any path. Its row still says vintage "unknown".
 */
const vintageAgrees = (recorded: Vintage, given: number | "NV") => recorded === "unknown" || recorded === given;

/** Each field given, checked against the row's own column: true agrees, false disagrees. */
export function fieldChecks(row: CatalogEntryRow, fields: CatalogFields): boolean[] {
  const checks: boolean[] = [];
  if (fields.volumeMl !== undefined) checks.push(row.volumeMl === fields.volumeMl);
  if (fields.packageKind !== undefined) checks.push(row.packageKind === fields.packageKind);
  if (fields.vintage !== undefined) checks.push(vintageAgrees(vintageOf(row), fields.vintage));
  return checks;
}

/** Within one wine: the release with the vintage given, then those with none recorded, then other years. */
const releaseRank = (row: CatalogEntryRow, given: number | "NV" | undefined) =>
  given === undefined ? 0 : vintageOf(row) === given ? 0 : vintageOf(row) === "unknown" ? 1 : 2;

type Keyed = { row: CatalogEntryRow; label: string; named: number; left: number; agreeing: number; wine: string; release: number };

/**
 * The listed rows, best fit first, so a row cap only ever cuts worse fits.
 * One lexicographic order, so the sort is total:
 * 1. name score: how many query words (filler left out) take a name word of
 *    their own, loosely, in producer plus wine name (as `searchCatalog` ranks
 *    its best fit), more first;
 * 2. how many of the given fields agree, more first;
 * 3. name words no query word took, fewer first (a name that is all the
 *    words before a longer one holding them);
 * 4. one wine's rows together, placed at the wine's first label;
 * 5. within one wine, the release rank (see `releaseRank`);
 * 6. label, then approval id.
 * No query word and no field (the whole catalog) is label order, apart from
 * keeping one wine's rows together.
 */
export function orderByFit(rows: readonly CatalogEntryRow[], query: string, fields: CatalogFields): CatalogEntryRow[] {
  const words = searchWords(query).filter((word) => !FILLER.has(word));
  const fitting = fittingFor(words);
  const keyed: Keyed[] = rows.map((row) => {
    const full = [...formsOf(row).full];
    const named = words.length === 0 ? 0 : pairedFitting(words, full, fitting);
    return { row, label: wineLabel(row), named, left: words.length === 0 ? 0 : full.length - named,
      agreeing: fieldChecks(row, fields).filter(Boolean).length, wine: row.wineId.toLowerCase(), release: releaseRank(row, fields.vintage) };
  });
  const tier = (entry: Keyed) => `${entry.named} ${entry.agreeing} ${entry.left} ${entry.wine}`;
  const first = new Map<string, string>();
  for (const entry of keyed) {
    const seen = first.get(tier(entry));
    if (seen === undefined || entry.label.localeCompare(seen) < 0) first.set(tier(entry), entry.label);
  }
  const anchor = (entry: Keyed) => first.get(tier(entry)) ?? entry.label;
  return keyed.sort((a, b) => b.named - a.named || b.agreeing - a.agreeing || a.left - b.left
    || anchor(a).localeCompare(anchor(b)) || a.wine.localeCompare(b.wine) || a.release - b.release
    || a.label.localeCompare(b.label) || a.row.approvalId.localeCompare(b.row.approvalId)).map((entry) => entry.row);
}
