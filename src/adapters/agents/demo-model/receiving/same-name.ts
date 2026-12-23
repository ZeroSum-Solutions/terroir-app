import { fitsWords } from "../follow-up/words";
import { normalizeText } from "../parse-intent";

const wordsIn = (text: string) => normalizeText(text).split(" ").filter(Boolean);
const LONGEST = 3;

/** Whether the words name anything at all: "--" and "the wine" don't. */
export const namesNothing = (words: string) => fitsWords("", words);

/**
 * Whether every word that was said is in the label, however it is spaced:
 * "Bin 389" is "Bin389". Whole words only, joined or split: "Pinot" is not
 * Pinotage. Words that name nothing fit nothing.
 */
export function fitsName(label: string, said: string): boolean {
  if (namesNothing(said)) return false;
  if (fitsWords(label, said)) return true;
  const held = wordsIn(label), words = wordsIn(said);
  const joined = new Set(held.flatMap((_, start) => Array.from({ length: Math.min(LONGEST, held.length - start) }, (__, more) => held.slice(start, start + more + 1).join(""))));
  const covered = words.reduce<boolean[]>((done, _, index) => {
    const end = index + 1;
    const fits = Array.from({ length: Math.min(LONGEST, end) }, (__, more) => end - more - 1)
      .some((start) => done[start] && (joined.has(words.slice(start, end).join("")) || (end - start === 1 && fitsWords("", words[start]))));
    return [...done, fits];
  }, [true]);
  return covered[words.length];
}

/**
 * `fitsName` for the one wine a delivery is prepared for. "A" opens "a Chablis"
 * and says nothing there, but after a name it is part of it: "Cuvée A" is not
 * Cuvée B.
 */
export function fitsWhole(name: string, said: string): boolean {
  if (!fitsName(name, said)) return false;
  const held = new Set(wordsIn(name)), words = wordsIn(said);
  const first = words.findIndex((word) => !namesNothing(word));
  return words.slice(first + 1).every((word) => (word !== "a" && word !== "an") || held.has(word));
}

/**
 * Whether the year that was said stands where the name has another number:
 * "Bin 2020" for Bin 389. The year is read as the vintage, so the words left
 * would fit. `query`: the words that still name the wine.
 */
export function yearForNumber(name: string, raw: string, year: number, query: string): boolean {
  const before = new RegExp(`(\\p{L}+)\\s+${year}(?!\\d)`, "u").exec(raw)?.[1];
  if (before === undefined) return false;
  const [word] = wordsIn(before), said = wordsIn(query);
  return wordsIn(name).some((held, index, all) => held === word && /^\d+$/.test(all[index + 1] ?? "") && all[index + 1] !== String(year) && !said.includes(all[index + 1]));
}
