/**
 * How the catalog lookup reads a name or a query: a set of words, and nothing
 * else. No size, vintage, unit, package or grouped number is ever read from
 * text; the model passes those in their own fields (see `catalog-search.ts`).
 * Matching lives in `catalog-fit.ts`, the decision in `catalog-search.ts`.
 */

/**
 * Compatibility forms folded (full-width "Ｂｒｕｔ" is "brut"), Latin accents
 * folded (marks of other scripts tell words apart and stay), a mark on no
 * letter or digit dropped, lower case. Folding only ever makes two texts the
 * same words, never two words of one text different, so it can only add
 * rivals, never remove one. It ranks candidates; spellings it does not join
 * are a search-quality limit, not a safety one (see `searchCatalog`).
 */
const fold = (text: string) => text.normalize("NFKD").replace(/(\p{Script=Latin})[\u0300-\u036f]+/gu, "$1")
  .replace(/(^|[^\p{L}\p{N}\p{M}])\p{M}+/gu, "$1").normalize("NFKC").toLowerCase();

/** A gap: any run of characters that are not a letter, digit or mark. Words are split at every gap. */
const GAP = /[^\p{L}\p{N}\p{M}]+/u;

/**
 * The words of a name or a query, each once: folded, split at every gap and
 * between digits and letters, so "50cl", "50 cl" and "50-cl" are the same
 * words. Every word, digits included, is a name word. The receiving lookup
 * normalizes much the same way; it lives outside this boundary, so the rule is
 * restated here.
 * The digit/letter split is the one case beyond the fold: it only joins texts ("Lot28", "Lot 28"), so it only adds rivals.
 */
export function searchWords(text: string): string[] {
  const words = fold(text).replace(/(\p{N})(\p{L})/gu, "$1 $2").replace(/(\p{L})(\p{N})/gu, "$1 $2").split(GAP);
  return [...new Set(words.filter((word) => word.length > 0))];
}

/** Words that say nothing about which wine. They only ever rank candidates; see `catalog-fit.ts`. */
export const FILLER = new Set(["the", "a", "an", "of", "some", "wine", "wines"]);

export const isNumber = (word: string) => /^\p{N}+$/u.test(word);

/**
 * The longest producer name, and the longest wine name, receiving accepts:
 * migration 0164 refuses a candidate whose producerName or wineName is over
 * 1000 characters. No constant for it exists on this side of the boundary.
 */
export const NAME_MAX = 1000;

/** The longest query: a literal producer name, one space and a literal wine name, each as long as receiving accepts. */
export const QUERY_MAX = NAME_MAX + 1 + NAME_MAX;
