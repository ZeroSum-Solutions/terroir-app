import { normalizeText } from "../parse-intent";

/** Words that carry an answer along but name nothing: "the 2019 one, please". */
const FILLER = new Set([
  "all", "an", "and", "actually", "are", "arrived", "at", "bottle", "bottles", "by", "came", "code", "counted", "delivery", "ending", "for", "from",
  "in", "is", "it", "its", "just", "mean", "meant", "millilitre", "millilitres", "milliliter", "milliliters", "ml", "my", "no", "of", "ok", "okay",
  "on", "one", "ones", "open", "our", "please", "sealed", "sorry", "thanks", "that", "the", "these", "think", "this", "those", "to", "us", "vintage",
  "was", "we", "were", "with", "wine", "yeah", "year", "yep", "yes",
]);
const PLACE_NOUN = new Set(["bay", "bin", "cabinet", "column", "fridge", "rack", "room", "row", "section", "shelf", "zone"]);

/**
 * The words of a short answer that say something. A single letter is kept only
 * where it can name a place ("Bin A", "the one in A"), never as an article.
 */
export function answerWords(text: string): string[] {
  const words = normalizeText(text).split(" ").filter(Boolean);
  return words.filter((word, index) => {
    if (/^[a-z]$/.test(word)) return index > 0 && (index === words.length - 1 || PLACE_NOUN.has(words[index - 1]));
    return !FILLER.has(word);
  });
}

/** Whether every word is a whole word of the label. A word outside a-z and 0-9 is compared as typed. */
export function fitsWords(label: string, words: string): boolean {
  const held = new Set(normalizeText(label).split(" "));
  const plain = label.toLowerCase();
  return words.split(/\s+/).filter(Boolean).every((word) => {
    const folded = normalizeText(word).split(" ").filter(Boolean);
    return folded.length === 0 ? !/\p{L}/u.test(word) || plain.includes(word.toLowerCase()) : folded.every((part) => held.has(part));
  });
}

/** "6 bottles of the 2019": a number of bottles said again. A year before "bottles" is a vintage, not an amount. */
const AMOUNT = /(?<![\w.-])(-?\d+(?:\.\d+)?)\s*(?:sealed\s+)?(?:bottles?|btls?)\b(?:\s+of\b)?/i;
export function takeAmount(text: string): { amount?: string; rest: string } {
  const found = AMOUNT.exec(text);
  if (!found || /^(?:1[89]|2[01])\d{2}$/.test(found[1])) return { rest: text };
  return { amount: found[1], rest: `${text.slice(0, found.index)} ${text.slice(found.index + found[0].length)}`.trim() };
}

/** The whole message is one amount: "12", "12 bottles", "it was 12". */
const BARE_AMOUNT = /^\s*(?:(?:it\s+was|it['’]?s|there\s+(?:were|are)|i\s+counted)\s+)?(-?\d+(?:\.\d+)?)\s*(bottles?|btls?|cans?|kegs?|boxes|ml|in\s+all|in\s+total)?[\s.!]*$/i;
export function bareAmount(text: string): { amount: string; ml: boolean } | null {
  const found = BARE_AMOUNT.exec(text);
  return found ? { amount: found[1], ml: found[2]?.toLowerCase() === "ml" } : null;
}
