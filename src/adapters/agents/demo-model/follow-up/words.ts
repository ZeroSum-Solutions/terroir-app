import { normalizeText } from "../parse-intent";

const wordsIn = (text: string) => normalizeText(text).split(" ").filter(Boolean);
/** Words of a request that say nothing about which wine. */
const EMPTY_WORDS = new Set(["the", "a", "an", "of", "some", "wine", "wines"]);

/** Whether every word is a whole word of the label. */
export function fitsWords(label: string, words: string): boolean {
  const held = new Set(wordsIn(label));
  return wordsIn(words).every((word) => held.has(word) || EMPTY_WORDS.has(word));
}
