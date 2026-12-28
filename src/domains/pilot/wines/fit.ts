import { isOneLetterSlip } from "@/domains/wine-knowledge/name-match";

import type { Fit, TypedWine, Vintage } from "./port";

/**
 * How well a wine fits typed words, for the version in memory. The database may choose another way to say how near a word is,
 * as long as the tests that share the port pass.
 */

/** Small letters without accents. Letters of another alphabet stay. A sign such as "№" is taken apart before the capitals go. */
const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
  .replace(/ß/gu, "ss").replace(/œ/gu, "oe").replace(/æ/gu, "ae").replace(/ø/gu, "o").replace(/ł/gu, "l");
const split = (folded: string) => folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const wordsIn = (text: string) => split(fold(text));
/** "d'Orsay" is typed as "dorsay" and as "orsay", and "Col·lecció" without its dot, which "ŀ" has only once it is folded. */
const joined = (text: string) => split(fold(text).replace(/['’]|(?<=l)·(?=l)/gu, ""));
/** For comparing a whole value, and for the order of a list. */
export const plain = (text: string) => wordsIn(text).join(" ");

/** Letters as the database counts them: one outside the first 65,536 is one, not two. */
const size = (word: string) => [...word].length;
const LETTERS = /^\p{L}+$/u;
/** 2 for the same word, 1 for its start or one slip, 0 for neither. A slip in a number is another number. */
function nearness(typed: string, words: ReadonlySet<string>): 0 | 1 | 2 {
  if (words.has(typed)) return 2;
  if (!LETTERS.test(typed)) return 0;
  const near = (word: string) => (size(typed) > 1 && word.startsWith(typed)) || (LETTERS.test(word) && size(word) >= 5 && isOneLetterSlip(typed, word));
  return [...words].some(near) ? 1 : 0;
}

/** `missing` is how many of the typed words aren't there, and `others` how many words of the two names nobody typed. */
type Fits = { fit: Fit; missing: number; others: number };
/** Null when less than half of the words are there. */
export function fitOf(text: string, wine: Omit<TypedWine, "style">, vintages: Vintage[]): Fits | null {
  const asked = joined(text);
  const texts = [wine.producer, wine.name, wine.region ?? "", wine.country ?? "", ...wine.grapes];
  const years = vintages.map((vintage) => (vintage === "non_vintage" ? "nv" : String(vintage)));
  const words = new Set([...texts.flatMap((one) => [...wordsIn(one), ...joined(one)]), ...years]);
  const found = asked.map((word) => nearness(word, words)).filter((near) => near > 0);
  const missing = asked.length - found.length;
  if (found.length === 0 || found.length < missing) return null;
  // Each word of the two names in every form it can be typed in, so that one with an apostrophe counts once.
  const named = `${wine.producer} ${wine.name}`.normalize("NFKD").split(/[^\p{L}\p{M}\p{N}'’·]+/u).map((one) => new Set([...joined(one), ...wordsIn(one)]));
  const others = named.filter((forms) => forms.size > 0 && !asked.some((typed) => nearness(typed, forms) > 0));
  return { fit: missing > 0 ? "part" : found.includes(1) ? "close" : "exact", missing, others: others.length };
}

/** For the order of a list: exact before close before part, then the fewest words missing, then the fewest others. */
export const fitKey = (fits: Fits | null) => (fits === null ? [0, 0, 0] : [["exact", "close", "part"].indexOf(fits.fit), fits.missing, fits.others]);
/** Then by producer and name, cut so that a cursor stays short. */
export const nameKeys = ({ producer, name }: { producer: string; name: string }) => [plain(producer).slice(0, 100), plain(name).slice(0, 100)];
