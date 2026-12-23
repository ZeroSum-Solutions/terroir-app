import { normalizeText } from "../parse-intent";

/** Whether every word is a whole word of the label. A word outside a-z and 0-9 is compared as typed. */
export function fitsWords(label: string, words: string): boolean {
  const held = new Set(normalizeText(label).split(" "));
  const plain = label.toLowerCase();
  return words.split(/\s+/).filter(Boolean).every((word) => {
    const folded = normalizeText(word).split(" ").filter(Boolean);
    return folded.length === 0 ? !/\p{L}/u.test(word) || plain.includes(word.toLowerCase()) : folded.every((part) => held.has(part));
  });
}
