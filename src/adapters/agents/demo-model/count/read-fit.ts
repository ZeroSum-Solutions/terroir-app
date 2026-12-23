import { isYear } from "../follow-up/amounts";
import type { Answer } from "../follow-up/answer";
import { holdsPhrase, isMagnumSize, type Option } from "../follow-up/options";
import type { ConfirmWhy } from "../follow-up/questions";
import type { CountIntentDraft, SaidLetter } from "./read-count";

/** Why a wine that fits what was said still needs a yes, the most telling first. */
const DOUBTS = ["place_word", "unsure", "name_year", "bare_number", "magnum", "open", "letter_apart", "other_letter", "unnamed"] as const satisfies readonly ConfirmWhy[];
export type Doubt = (typeof DOUBTS)[number];

/** `doubts`: empty when every word is a word of its name, or its vintage or size. `begun`: the words that only start one of its name. */
export type Fit = { doubts: Doubt[]; begun: string[] };

export type Said = Pick<CountIntentDraft, "wineTokens" | "volumeMl" | "letters" | "contained">;

const isNumber = (word: string) => /^\p{N}+$/u.test(word);
const isLetter = (word: string | undefined) => word !== undefined && /^[a-z]$/.test(word);
const isOpen = (word: string) => /^open(?:ed)?$/.test(word);
export const saysOpen = (words: readonly string[]) => words.some(isOpen);
export const withoutOpen = (words: readonly string[]) => words.filter((word) => !isOpen(word));

/** "Cuvée A" is not "A Mano, Cuvée B": a letter stands beside the word it was said with. Null when it is another wine's. */
export function readLetter(name: readonly string[], { word, before, after, article }: SaidLetter): Doubt | "fits" | null {
  if ((before !== undefined && holdsPhrase(name, [before, word])) || (after !== undefined && holdsPhrase(name, [word, after]))) return "fits";
  const otherBefore = after !== undefined && name.some((held, at) => held === after && isLetter(name[at - 1]));
  // "A Barbera" is any Barbera, d'Alba too. Only "B Cuvée" has a letter of its own where the article stands.
  if (article) return otherBefore ? "other_letter" : "fits";
  const otherAfter = before !== undefined && name.some((held, at) => held === before && isLetter(name[at + 1]));
  if (!name.includes(word) || otherBefore || otherAfter) return null;
  return [before, after].some((beside) => beside !== undefined && name.includes(beside)) ? "letter_apart" : "fits";
}

/** Whether the name has another number after the word this one was said after: "Bin 750" is not Bin 389, whatever its size. */
export const hasOtherNumber = (name: readonly string[], before: string | undefined, word: string) =>
  before !== undefined && !holdsPhrase(name, [before, word]) && name.some((held, at) => name[at - 1] === before && isNumber(held) && !isYear(held));

/**
 * How a word that can also say something about the bottle stands in the name.
 * `beside`: next to a word it was said with. `alone`: it was said with no other
 * word of a name. `apart`: the name has it somewhere else.
 */
function standing(name: readonly string[], words: readonly string[], at: number): "beside" | "alone" | "apart" | null {
  if (!name.includes(words[at])) return null;
  const [before, after] = [words[at - 1], words[at + 1]].map((word) => (word === undefined || isNumber(word) || isLetter(word) || word === "nv" ? undefined : word));
  if (before === undefined && after === undefined) return "alone";
  return (before !== undefined && holdsPhrase(name, [before, words[at]])) || (after !== undefined && holdsPhrase(name, [words[at], after])) ? "beside" : "apart";
}

/** How the words that were said fit one wine. Null when one of them is no part of it. */
export function readFit(option: Option, { wineTokens, volumeMl, letters = [], contained }: Said): Fit | null {
  if (volumeMl !== undefined && option.volumeMl !== volumeMl) return null;
  const { name } = option, begun: string[] = [], found = new Set<Doubt>();
  let named = letters.some(({ article }) => !article);
  for (const letter of letters) {
    const read = readLetter(name, letter);
    if (read === null) return null;
    if (read !== "fits") found.add(read);
  }
  const begins = (word: string) => word.length > 2 && name.some((held) => held.startsWith(word));
  for (const [at, word] of wineTokens.entries()) {
    if (option.vintage === word || (word === "unknown" && option.vintageUnknown) || isLetter(word)) continue;
    const before = wineTokens[at - 1];
    if (isNumber(word) && !isYear(word) && hasOtherNumber(name, before, word)) return null;
    if (isOpen(word)) {
      // Anywhere but in its own place in this name, it says the bottles were opened.
      const stands = standing(name, wineTokens, at);
      if (stands !== "beside" && stands !== "alone") return null;
      if (stands === "alone") found.add("open");
      named = true;
    } else if (word === "magnum" && name.includes(word)) {
      // "4 magnum" alone is as likely a size; "4 bottles of Magnum" is a name.
      const stands = standing(name, wineTokens, at);
      if ((stands === "apart" || (stands === "alone" && !contained)) && !isMagnumSize(option, word)) found.add("magnum");
      named = true;
    } else if (name.includes(word)) {
      if (isYear(word)) found.add("name_year");
      else named = true;
    } else if (isMagnumSize(option, word)) continue;
    // "Chablis 750" may be its size, or a wine of another name.
    else if (isNumber(word) && option.volumeMl === Number(word)) {
      if (before !== undefined && (name.includes(before) || begins(before))) found.add("bare_number");
    } else if (option.place.includes(word)) found.add("place_word");
    else if (begins(word)) { begun.push(word); found.add("unsure"); }
    else return null;
  }
  if (!named && found.size === 0) found.add("unnamed");
  return { doubts: DOUBTS.filter((doubt) => found.has(doubt)), begun };
}

/** The first doubt that the answers since have not settled. Each is settled only by an answer about that very thing. */
export function openDoubt(option: Option, { doubts, begun }: Fit, said: readonly Answer[], listed: boolean): Doubt | null {
  const phrases = said.flatMap((answer) => answer.phrases), words = phrases.flat().filter((word) => option.name.includes(word));
  const saidSize = said.some((answer) => answer.volumeMl !== undefined && answer.volumeMl === option.volumeMl);
  const settled: Record<Doubt, () => boolean> = {
    unsure: () => begun.every((start) => words.some((word) => word.startsWith(start))),
    name_year: () => said.flatMap((answer) => answer.vintages).some((year) => year === option.vintage || (year === "unknown" && option.vintageUnknown)),
    bare_number: () => saidSize,
    magnum: () => saidSize,
    open: () => false,
    letter_apart: () => phrases.some((phrase) => phrase.some(isLetter)),
    other_letter: () => phrases.some((phrase) => phrase.some(isLetter)),
    place_word: () => phrases.length > 0 || said.some((answer) => answer.places.length + answer.spots.length > 0),
    // A question about the amount names the wine only once the page or the words settled it.
    unnamed: () => said.length > 0 || listed,
  };
  return doubts.find((doubt) => !settled[doubt]()) ?? null;
}
