import { hasOtherNumber, readLetter } from "../count/read-fit";
import { isYear } from "../follow-up/amounts";
import { fitsWords, saysNothing, wordsIn } from "../follow-up/words";

const LONGEST = 3;

/** Whether the words name anything at all: "--" and "the wine" don't. */
export const namesNothing = (words: string) => fitsWords("", words);

/**
 * Whether a letter or a number that was said stands beside another word in the
 * label, read as a count reads it: "Cuvée A" is not "A Mano, Cuvée B", and
 * "Cuvée 2" is not "Block 2, Cuvée 1".
 */
export function isMisplaced(label: string, said: string): boolean {
  const held = wordsIn(label), words = wordsIn(said), empty = saysNothing(words);
  return words.some((word, at) => {
    const before = empty[at - 1] ? undefined : words[at - 1];
    if (/^\d+$/.test(word)) return !isYear(word) && hasOtherNumber(held, before, word);
    if (!/^[a-z]$/.test(word) || !(empty[at] || held.includes(word))) return false;
    return readLetter(held, { word, before, after: words[at + 1], ...(empty[at] ? { article: true as const } : {}) }) !== "fits";
  });
}

/**
 * Whether every word that was said is in the label, however it is spaced:
 * "Bin 389" is "Bin389". Whole words only, joined or split: "Pinot" is not
 * Pinotage. Words that name nothing fit nothing.
 */
export function fitsName(label: string, said: string): boolean {
  if (namesNothing(said) || isMisplaced(label, said)) return false;
  if (fitsWords(label, said)) return true;
  const held = wordsIn(label), words = wordsIn(said), empty = saysNothing(words);
  const joined = new Set(held.flatMap((_, start) => Array.from({ length: Math.min(LONGEST, held.length - start) }, (__, more) => held.slice(start, start + more + 1).join(""))));
  const covered = words.reduce<boolean[]>((done, _, index) => {
    const end = index + 1;
    const fits = Array.from({ length: Math.min(LONGEST, end) }, (__, more) => end - more - 1)
      .some((start) => done[start] && (joined.has(words.slice(start, end).join("")) || (end - start === 1 && empty[start])));
    return [...done, fits];
  }, [true]);
  return covered[words.length];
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
