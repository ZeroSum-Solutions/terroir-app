import { normalizeText } from "../parse-intent";

export const wordsIn = (text: string) => normalizeText(text).split(" ").filter(Boolean);
/** Words of a request that say nothing about which wine. */
const EMPTY_WORDS = new Set(["the", "of", "some", "wine", "wines"]);
const ARTICLE = /^an?$/;
const BEFORE_NAME = /^(?:the|of|some|an?)$/;

/** Which of the words say nothing about which wine. "A Chablis" is any Chablis, but once a name has begun, "a" is part of it: "Cuvée A" is not Cuvée B. */
export const saysNothing = (words: readonly string[]): boolean[] => {
  const name = words.findIndex((word) => !BEFORE_NAME.test(word)), start = name < 0 ? words.length : name;
  return words.map((word, at) => (ARTICLE.test(word) ? at < start : EMPTY_WORDS.has(word)));
};

/** Whether every word is a whole word of the label. */
export function fitsWords(label: string, said: string): boolean {
  const held = new Set(wordsIn(label)), words = wordsIn(said), empty = saysNothing(words);
  return words.every((word, at) => held.has(word) || empty[at]);
}
