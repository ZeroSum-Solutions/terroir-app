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
