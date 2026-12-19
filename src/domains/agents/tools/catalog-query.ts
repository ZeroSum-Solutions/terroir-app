import type { CatalogEntryRow } from "./ports";

/**
 * How the catalog lookup reads a name or a query: the words, and for a query
 * every way its numbers and detail words can be read. Matching lives in
 * `catalog-fit.ts`, the decision in `catalog-search.ts`.
 */

/**
 * Compatibility forms folded (full-width "１，５００ｍｌ" is "1,500ml"), Latin
 * accents folded (marks of other scripts tell words apart and stay), a mark on
 * no letter or digit dropped, lower case.
 */
const fold = (text: string) => text.normalize("NFKD").replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
  .replace(/(^|[^\p{L}\p{N}\p{M}])\p{M}+/gu, "$1").normalize("NFKC").toLowerCase();

/** A gap: any run of characters that are not a letter, digit or mark. Words are split at gaps. */
const GAP = "[^\\p{L}\\p{N}\\p{M}]+";

/** Letters and digits split apart ("750ml" reads as "750" and "ml"); every gap separates words. */
const wordsOf = (text: string) => text.replace(/(\p{N})(\p{L})/gu, "$1 $2").replace(/(\p{L})(\p{N})/gu, "$1 $2")
  .split(new RegExp(GAP, "u")).filter((word) => word.length > 0);

/**
 * Words of a wine's name: folded, a grouped thousand joined ("1,500" is
 * 1500), letters and digits split apart. The receiving lookup normalizes much
 * the same way; it lives outside this boundary, so the rule is restated here.
 */
export function searchWords(text: string): string[] {
  return wordsOf(fold(text).replace(/(?<![\p{N},.])(\p{N}{1,2}),(\p{N}{3})(?![\p{N},.])/gu, "$1$2"));
}

/** Words that say nothing about which wine. They are never dropped: see `catalog-search.ts`. */
export const FILLER = new Set(["the", "a", "an", "of", "some", "wine", "wines"]);
export const LIST_WORDS = new Set(["wine", "wines"]);
const SIZE_UNITS: Record<string, number> = { ml: 1, cl: 10 };
/** Package words, as the schema names the kinds. "Bag in box" is three words, read in `tokensOf`. */
const KIND_WORDS: Record<string, string> = { bottle: "bottle", bottles: "bottle", can: "can", cans: "can", keg: "keg", kegs: "keg" };
const BAG_IN_BOX = ["bag", "in", "box"];
const MAGNUM_WORDS = new Set(["magnum", "magnums"]);
/** Numbers a person is likely to mean as a size in ml even without saying "ml". */
const USUAL_SIZES = new Set(["187", "200", "250", "330", "375", "500", "620", "700", "720", "750", "1000", "1500", "3000", "4500", "5000", "6000", "9000"]);

export const isNumber = (word: string) => /^\p{N}+$/u.test(word);
/** The vintage years the schema allows. */
const isYear = (word: string) => /^\d{4}$/.test(word) && Number(word) >= 1800 && Number(word) <= 2200;

export type Field = "vintage" | "size" | "kind";
/** A vintage, size or package the person gave, checked against its own field. `sure` is false for a size said without a unit. */
export type Detail = { field: Field; sure: boolean; agrees: (row: CatalogEntryRow) => boolean };
/** A query word: a name word, a detail, or a word that reads either way ("2000", "750", "magnum", "can"). */
type Token = { words: string[]; detail?: Detail };

const vintageIs = (year: number): Detail => ({ field: "vintage", sure: true, agrees: (row) => row.vintageKind === "year" && row.vintageYear === year });
const NON_VINTAGE: Detail = { field: "vintage", sure: true, agrees: (row) => row.vintageKind === "non_vintage" };
const sizeIs = (ml: number, sure: boolean): Detail => ({ field: "size", sure, agrees: (row) => row.volumeMl === ml });
const kindIs = (kind: string): Detail => ({ field: "kind", sure: true, agrees: (row) => row.packageKind === kind });
/** A magnum is a 1500 ml bottle, never 1500 ml of something else. */
const MAGNUM: Detail = { field: "size", sure: true, agrees: (row) => row.volumeMl === 1500 && row.packageKind === "bottle" };

function tokensOf(words: readonly string[]): Token[] {
  const tokens: Token[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    const next = words[index + 1];
    if (isNumber(word) && next !== undefined && Object.hasOwn(SIZE_UNITS, next)) {
      tokens.push({ words: [], detail: sizeIs(Number(word) * SIZE_UNITS[next], true) });
      index += 1;
    } else if (isYear(word)) tokens.push({ words: [word], detail: vintageIs(Number(word)) });
    else if (USUAL_SIZES.has(word)) tokens.push({ words: [word], detail: sizeIs(Number(word), false) });
    else if (word === "nv") tokens.push({ words: [word], detail: NON_VINTAGE });
    else if (word === "non" && next === "vintage") {
      tokens.push({ words: [word, next], detail: NON_VINTAGE });
      index += 1;
    } else if (BAG_IN_BOX.every((part, offset) => words[index + offset] === part)) {
      tokens.push({ words: [...BAG_IN_BOX], detail: kindIs("bag_in_box") });
      index += BAG_IN_BOX.length - 1;
    } else if (MAGNUM_WORDS.has(word)) tokens.push({ words: [word], detail: MAGNUM });
    else if (Object.hasOwn(KIND_WORDS, word)) tokens.push({ words: [word], detail: kindIs(KIND_WORDS[word]) });
    else tokens.push({ words: [word] });
  }
  return tokens;
}

/**
 * One way to read the query. `ambiguous` when the reading leans on a guess:
 * a size said without a unit, a grouped number read one of its two ways, or a
 * word that could be a detail taken as a name word while no other word gives
 * that detail ("Cuvée 2000": the name, or the 2000 vintage).
 */
export type Reading = { names: string[]; details: Detail[]; ambiguous: boolean; clash: boolean };

/**
 * At most this many readings in all. Past it, each text is read once, every
 * either-way word as a detail, and flagged ambiguous, so it is never exact.
 */
const MAX_READINGS = 16;

function readingsOf(tokens: readonly Token[], grouped: boolean, texts: number): Reading[] {
  const either = tokens.filter((token) => token.detail && token.words.length > 0);
  const tried = texts * 2 ** either.length <= MAX_READINGS;
  const readings: Reading[] = [];
  for (let mask = 0; mask < (tried ? 2 ** either.length : 1); mask += 1) {
    const asName = new Set(either.filter((_, bit) => (mask >> bit) & 1));
    const names: string[] = [];
    const details: Detail[] = [];
    for (const token of tokens) {
      if (token.detail && !asName.has(token)) details.push(token.detail);
      else names.push(...token.words);
    }
    const claimed = details.map((detail) => detail.field);
    const clash = new Set(claimed).size < claimed.length;
    const guessed = [...asName].some((token) => !claimed.includes(token.detail!.field));
    readings.push({ names, details, clash, ambiguous: !tried || grouped || guessed || details.some((detail) => !detail.sure) });
  }
  return readings;
}

/**
 * A grouped number: digit groups with a gap between each. Any gap, because the
 * word split reads any gap between "1" and "500" as two numbers, so the joined
 * reading must be tried for every gap the split honours.
 */
const GROUP = new RegExp(`(?<!\\p{N})\\p{N}{1,3}(?:${GAP}\\p{N}{3})+(?!\\p{N})`, "gu");
/** A gap made of one punctuation mark or symbol ("1,500", "1.500", "1'500", "1·500") joins wherever it stands. */
const TIGHT = /^[\p{P}\p{S}]$/u;
/** Spaces made for digit groups; kept apart from a plain space before the compatibility fold turns them into one. */
const GROUP_SPACES = /(?<=\p{N})[\u00a0\u2007\u2009\u202f](?=\p{N})/gu;
/** A unit right after the number, across any gap ("500 ml", "500-ml"), as the word split reads it. */
const UNIT_NEXT = new RegExp(`^(?:${GAP})?(?:ml|cl)(?![\\p{L}\\p{M}])`, "u");
const LARGEST_GROUPED = 99_999;

/**
 * The texts a query can stand for. A grouped number reads as one number or as
 * its parts ("1,500ml": 1500 ml, or "1" and 500 ml) unless one reading is
 * impossible ("2,000": a part "000" is no number). With any other gap (a
 * space, a tab, ", ") it is read as grouped only right before a unit and only
 * as a size a package can have, so "Bin 389 750ml" stays two numbers.
 * `grouped` says whether there was more than one text.
 */
function textsOf(query: string): { texts: string[]; grouped: boolean } {
  const folded = fold(query.replace(GROUP_SPACES, "'"));
  let texts = [""];
  let last = 0;
  for (const found of folded.matchAll(GROUP)) {
    const run = found[0];
    const parts = run.split(/[^\p{N}]+/u);
    const joined = parts.join("");
    const spaced = run.split(/\p{N}+/u).some((gap) => gap.length > 0 && !TIGHT.test(gap));
    const beforeUnit = UNIT_NEXT.test(folded.slice(found.index + run.length));
    const canJoin = !spaced || (beforeUnit && Number(joined) <= LARGEST_GROUPED);
    const canSplit = parts.slice(1).every((part) => !part.startsWith("0"));
    const ways = canJoin && canSplit ? [joined, parts.join(" ")] : canJoin ? [joined] : [run];
    const before = folded.slice(last, found.index);
    texts = texts.flatMap((text) => ways.map((way) => `${text}${before} ${way} `)).slice(0, 8);
    last = found.index + run.length;
  }
  const tail = folded.slice(last);
  return { texts: texts.map((text) => text + tail), grouped: texts.length > 1 };
}

/** Every reading of a query; the first reads every either-way word as a detail and every grouped number whole. */
export function readQuery(query: string): { readings: Reading[]; empty: boolean } {
  const { texts, grouped } = textsOf(query);
  const readings = texts.flatMap((text) => readingsOf(tokensOf(wordsOf(text)), grouped, texts.length));
  return { readings, empty: wordsOf(texts[0]).length === 0 };
}
