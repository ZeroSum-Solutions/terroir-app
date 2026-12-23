import { normalizeText } from "../parse-intent";

const wordsIn = (text: string) => normalizeText(text).split(" ").filter(Boolean);
/** Words of a request that say nothing about which wine. */
const EMPTY_WORDS = new Set(["the", "of", "some", "wine", "wines"]);
const ARTICLE = /^an?$/;

/** Whether every word is a whole word of the label. */
export function fitsWords(label: string, words: string): boolean {
  const held = new Set(wordsIn(label));
  // "A Chablis" is any Chablis, but "Cuvée A" is not Cuvée B.
  return wordsIn(words).every((word, at) => held.has(word) || EMPTY_WORDS.has(word) || (at === 0 && ARTICLE.test(word)));
}
