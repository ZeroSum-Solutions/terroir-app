import { FILLER, isNumber, searchWords } from "./catalog-query";
import { wineLabel } from "./labels";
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
export const covers = (query: readonly string[], forms: Forms, fits: Fits = loose) =>
  query.length > 0 && paired(query, [...forms.full], fits) === query.length;

type Fits = (queryWord: string, nameWord: string) => boolean;
const REMEMBERED_MAX = 500_000;

/**
 * `loose`, remembered for one search: the names of a catalog share most of
 * their words, so a long query against a large catalog compares each pair of
 * words once. Past `REMEMBERED_MAX` pairs it stops remembering and still answers.
 */
export function rememberedLoose(): Fits {
  const known = new Map<string, boolean>();
  return (queryWord, nameWord) => {
    const key = `${queryWord}\u0000${nameWord}`;
    const seen = known.get(key);
    if (seen !== undefined) return seen;
    const fits = loose(queryWord, nameWord);
    if (known.size < REMEMBERED_MAX) known.set(key, fits);
    return fits;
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
 * No query word and no field (the whole catalog) is label order.
 */
export function orderByFit(rows: readonly CatalogEntryRow[], query: string, fields: CatalogFields): CatalogEntryRow[] {
  const words = searchWords(query).filter((word) => !FILLER.has(word));
  const fits = rememberedLoose();
  const keyed: Keyed[] = rows.map((row) => {
    const full = [...formsOf(row).full];
    const named = words.length === 0 ? 0 : paired(words, full, fits);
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
