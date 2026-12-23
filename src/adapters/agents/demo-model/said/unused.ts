import type { Option } from "../follow-up/options";
import { isYear, unitOf, type SaidUnit, type Token } from "./tokens";

/** The amount a count or a delivery is for, once it is known. */
export type Amount = { value: number; unit: SaidUnit | null };

export type Around = {
  amount?: Amount;
  /** The wine is the one on the page, or was picked from a list, so "this one" is about it. */
  isPointed?: boolean;
  /** What a question may also say, such as "tonight". */
  asks?: ReadonlySet<string>;
  /** A question may name a place with no "in" before it. */
  isPlaceLoose?: boolean;
};

export type Reading = {
  /** What was said that is nothing of this wine's, in runs, as it was said. */
  left: string[];
  /** Which of the words were used, one for each. */
  used: readonly boolean[];
  /** Some of it is this wine's own name. */
  isNamed: boolean;
  /** The place is the one that was said, and not only part of its name. */
  isPlace: boolean;
  /** A year in its name that may have been said as the vintage, which is another: "Nebbiolo 2019" for the 2020 of a wine called that. */
  doubtful?: string;
};

const LONGEST = 3;
const FILLERS = new Set("of the our my some wine wines vintage please thanks thank you here today tonight now altogether".split(" "));
/** Whole phrases that say nothing of which wine, how many or where. */
const PHRASES = ["in stock", "on hand", "in total", "in all", "just now", "right now", "so far", "this morning", "this afternoon", "this evening"].map((phrase) => phrase.split(" "));
/** What is left in an open bottle: "300 ml left in the bottle of Chablis". */
const IN_BOTTLE = ["left in the open bottle", "left in the bottle", "remaining in the bottle", "left in this bottle", "in the open bottle", "in the bottle", "in this bottle"].map((phrase) => phrase.split(" "));
const POINTING = new Set(["this", "that", "these", "it", "selected", "current"]);
const PLACED = new Set(["in", "at", "on", "from", "into", "to"]);
const ARTICLES = new Set(["the", "our", "my", "of"]);
/** A letter or a number says nothing on its own: "A", "2", "389". */
const isSingle = (word: string) => /^(?:\p{L}|\p{N}+)$/u.test(word);
/** Says too little on its own to be a name: "Open", which may be the bottles, and the words that only join. */
const JOINS = new Set(["the", "of", "and", "de", "di", "la", "le", "a", "an", "open", "opened", "wine", "magnum", "magnums"]);

/** Every run of up to three words, written as one. */
const windows = (words: readonly string[]) => new Set(words.flatMap((_, start) =>
  Array.from({ length: Math.min(LONGEST, words.length - start) }, (__, more) => words.slice(start, start + more + 1).join(""))));

/**
 * The one check of what was said against one wine. Every word, letter and
 * number has to be its name, its vintage, its size, its container, its place
 * or a filler; the rest is `left`. A letter or a number is the name's only
 * beside its own neighbour: "Cuvée A" is not "A Mano, Cuvée B". Wines are
 * compared by this function and no other, in counts, deliveries and questions.
 */
export function readAgainst(said: readonly Token[], option: Option, { amount, isPointed = false, asks, isPlaceLoose = false }: Around = {}): Reading {
  const { name, place } = option, held = windows(name);
  const text = said.map((token) => token.text), used = said.map(() => false), named = said.map(() => false);
  const isWords = (at: number, phrase: readonly string[]) => phrase.every((word, offset) => text[at + offset] === word && !said[at + offset].role);
  const take = (from: number, count: number) => { for (let at = from; at < from + count; at += 1) used[at] = true; };
  const canName = (token: Token) => (token.kind === "word" || token.kind === "number") && token.role !== "amount" && !token.isSize;

  // The name, as whole words, joined or split: "Bin 389" is "Bin389", and "Pinot" is not Pinotage.
  for (let size = LONGEST; size > 0; size -= 1) {
    for (let at = 0; at + size <= said.length; at += 1) {
      const part = said.slice(at, at + size);
      if (!part.every(canName) || !held.has(part.map((token) => token.text).join(""))) continue;
      if (size === 1 && (isSingle(text[at]) || /^(?:open(?:ed)?|magnums?)$/.test(text[at]))) continue;
      for (let word = at; word < at + size; word += 1) named[word] = true;
      take(at, size);
    }
  }
  const doubtful = said.find(({ text: year }, at) => named[at] && /^(?:19|20)\d{2}$/.test(year) && option.vintage !== year && !(option.vintage && text.includes(option.vintage)))?.raw;
  const isNamed = said.some((token, at) => named[at] && !JOINS.has(token.text) && (!isSingle(token.text) || named[at - 1] || named[at + 1]));

  // The place, by its own words in its own order: "Bin 2" is not "Bin 1, Rack 2".
  let isPlace = true;
  for (let at = 0; at < said.length; at += 1) {
    if (said[at].role || !(PLACED.has(text[at]) || (isPlaceLoose && !used[at]))) continue;
    let start = PLACED.has(text[at]) ? at + 1 : at;
    while (ARTICLES.has(text[start]) && !place.includes(text[start])) start += 1;
    const lengths = place.map((_, from) => { let count = 0; while (from + count < place.length && text[start + count] === place[from + count] && !said[start + count].role) count += 1; return count; });
    const longest = Math.max(0, ...lengths);
    if (longest === 0 || (longest === 1 && place.length > 1 && isSingle(text[start]))) continue;
    if (longest < place.length) isPlace = false;
    take(at, start + longest - at);
  }

  const beside = (at: number, step: 1 | -1) => { let next = at + step; while (ARTICLES.has(text[next]) && !named[next]) next += step; return next; };
  /** "Bin 2020" for Bin 389: the name has another number right there. */
  const standsForAnother = (at: number) => named[at - 1] && name.some((word, index) => word === text[at - 1] && /^\d/.test(name[index + 1] ?? ""));
  let hasYear = false;
  said.forEach((token, at) => {
    const word = token.text;
    if (used[at]) return;
    if (token.role === "amount") {
      const unit = unitOf(word);
      // A number that was said holds as the amount. Its container has to be this wine's.
      used[at] = unit === null || unit === "case" || unit === "package" || unit === "ml" || unit === option.kind;
      return;
    }
    if (token.kind === "odd") return;
    if (token.kind === "size" || token.isSize) { used[at] = option.volumeMl === (token.isSize ? 1500 : Number(word)); return; }
    if (token.kind === "number") {
      if (!hasYear && option.vintage === word && isYear(word) && !standsForAnother(at)) { hasYear = true; used[at] = true; }
      else if (option.volumeMl === Number(word) && named[beside(at, 1)] && !standsForAnother(at)) used[at] = true;
      else if (token.role === "lead" && amount?.value === Number(word)) used[at] = true;
      return;
    }
    const phrase = [...PHRASES, ...(amount?.unit === "ml" || asks ? IN_BOTTLE : [])].find((words) => isWords(at, words));
    if (phrase) { take(at, phrase.length); return; }
    if (word === "nv") used[at] = option.vintage === "nv";
    else if (word === "non" && text[at + 1] === "vintage") { if (option.vintage === "nv") take(at, 2); }
    else if (/^magnums?$/.test(word)) used[at] = option.volumeMl === 1500;
    // The A of "Cuvée A bottles" is the name's, and not the "a" of "a bottle".
    else if (word === "a" || word === "an") used[at] = !named[at - 1] && (unitOf(text[at + 1]) !== null || text[at + 1] === "magnum" || (named[at + 1] ? !name.some((part) => part !== "s" && /^\p{L}$/u.test(part)) : token.raw !== "A" && asks?.has(word) === true));
    else if (word === "from" && named[at + 1]) used[at] = true;
    else if (unitOf(word) !== null) used[at] = unitOf(word) === option.kind || (unitOf(word) === "case" && asks?.has(word) === true);
    else if (word === "in" && isContainer(said, at)) used[at] = true;
    else if (POINTING.has(word) && isPointed) take(at, /^(?:wine|bottle|btl|one)s?$/.test(text[at + 1] ?? "") && !said[at + 1].role ? 2 : 1);
    else if (amount?.unit === "ml" && /^(?:left|remaining)$/.test(word) && said[at - 1]?.role === "amount") used[at] = true;
    else if (amount?.unit === "ml" && /^open(?:ed)?$/.test(word) && unitOf(text[at + 1]) === "bottle") used[at] = true;
    else if (word === "sealed" || word === "unopened") used[at] = amount?.unit !== "ml" && (said[at - 1]?.role === "amount" || said[at + 1]?.role === "amount");
    // "Short in the cellar" is a place, and no wine called Cellar Reserve.
    else used[at] = FILLERS.has(word) || (asks?.has(word) === true && !(/^(?:in|at)$/.test(word) && ARTICLES.has(text[at + 1]) && named[beside(at, 1)]));
  });
  return { left: runsOf(said, used), used, isNamed, isPlace, ...(doubtful ? { doubtful } : {}) };
}

/** "In bottles", "in 750 ml bottles". */
const isContainer = (said: readonly Token[], at: number) => {
  let next = at + 1;
  while (said[next] && (said[next].kind === "size" || /^(?:an?|the)$/.test(said[next].text))) next += 1;
  return unitOf(said[next]?.text) !== null;
};

/** What is left, with the small words between: "in the garage" and not "in" and "garage". */
function runsOf(said: readonly Token[], used: readonly boolean[]): string[] {
  const runs: string[][] = [];
  let last = -2;
  said.forEach((token, at) => {
    if (used[at]) return;
    const between = said.slice(last + 1, at);
    if (last >= 0 && between.every((word) => ARTICLES.has(word.text))) runs.at(-1)!.push(...between.map((word) => word.raw), token.raw);
    else runs.push([token.raw]);
    last = at;
  });
  return runs.map((run) => run.join(" "));
}

/** The words that may name a wine, to search with. None: "6 bottles", "4 of these", "6 of the 2019". A first number with no unit is left out. */
export const nameWordsIn = (said: readonly Token[]) => said.filter(({ role, isSize, kind, text }) => role === undefined && !isSize
  && (kind === "word" ? !FILLERS.has(text) && !POINTING.has(text) && !PLACED.has(text) && unitOf(text) === null && !/^(?:an?|and|those|them|ones?|more|total|magnums?|nv|venue|stock)$/.test(text) : kind === "number" && !isYear(text)))
  .map(({ text }) => text);
