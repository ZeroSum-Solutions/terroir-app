import { ARTICLES, FAMILY_ENDINGS, FIRST_NAMES, HOUSE_WORDS, JOINERS, PLACES, STYLES } from "./wine-words";

/**
 * Splits "producer wine" names into the two parts, for lists that write them in one column. A list tells most of it
 * itself: a producer with several wines is a beginning that repeats and then differs. The rest comes from wine words
 * and from producers the restaurant already has. Words are never changed, added or dropped, and a split that rests on
 * a guess says so, so a person can check it.
 */
export type ProducerSplit = { producer: string; wine: string; sure: boolean };

/** One spelling for comparing: no accents, no case, hyphens and apostrophes as spaces, "et" and "and" as "&". */
export function foldName(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/œ/g, "oe").replace(/&/g, " & ")
    .replace(/[^\p{L}\p{N}&]+/gu, " ").trim().split(" ").map((word) => (word === "et" || word === "and" ? "&" : word)).join(" ");
}

type Word = { text: string; fold: string; parts: string[] };
type Name = { words: Word[] };
const nameOf = (text: string): Name => ({
  words: text.trim().split(/\s+/).map((word) => { const fold = foldName(word); return { text: word, fold, parts: fold.split(" ") }; }),
});

function phraseIndex(phrases: string[]): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const phrase of phrases) {
    const first = phrase.split(" ", 1)[0];
    index.set(first, [...(index.get(first) ?? []), phrase]);
  }
  return index;
}
const PLACE_INDEX = phraseIndex(PLACES);
const STYLE_INDEX = phraseIndex(STYLES);

/** Whether a listed phrase starts at this word. Joined words count part by part, so "Gevrey-Chambertin" is found. */
function startsPhrase(words: Word[], at: number, index: Map<string, string[]>): boolean {
  const candidates = index.get(words[at].parts[0]);
  if (!candidates) return false;
  const rest = words.slice(at, at + 6).map((word) => word.fold).join(" ");
  // The phrase must end where a word of the name ends: "Savagnin" is a grape, "Beaune-Exemple" is somebody.
  return candidates.some((phrase) => {
    if (rest !== phrase && !rest.startsWith(`${phrase} `)) return false;
    let length = 0;
    for (const word of words.slice(at)) {
      length += word.fold.length + (length > 0 ? 1 : 0);
      if (length >= phrase.length) return length === phrase.length || word.parts.length > 2;
    }
    return false;
  });
}

const joins = (word: Word) => JOINERS.has(word.fold) || word.fold === "" || /['’]$/.test(word.text) && word.text.length <= 3;
const INITIALS = /^\p{Lu}&\p{Lu}$/u;
const LINKS = new Set(["&", "e", "y", "und"]);
const isFirstName = (word: Word) => word.parts.every((part) => FIRST_NAMES.has(part));
/**
 * Whether the first `end` words can be a whole producer: not cut inside a phrase, and more than house words or first
 * names. Before a place, first names and house words may do: "Comte Lucien Pommard".
 */
function canEnd(words: Word[], end: number, beforePlace = false): boolean {
  if (end < 1 || end >= words.length) return false;
  const next = words[end];
  if (joins(words[end - 1]) || LINKS.has(next.fold) || FAMILY_ENDINGS.has(next.fold) || INITIALS.test(next.text) && end + 1 < words.length) return false;
  const telling = words.slice(0, end).filter((word) => !joins(word) && !word.parts.every((part) => HOUSE_WORDS.has(part) || JOINERS.has(part)));
  if (telling.some((word) => !isFirstName(word))) return true;
  return beforePlace && telling.length > 0 && end > 1;
}

const beginning = (words: Word[], end: number) => words.slice(0, end).map((word) => word.fold).filter(Boolean).join(" ");

/** The first place, grape or style word that can end the producer before it. */
function wordBoundary(words: Word[]): { end: number; place: boolean } | null {
  for (let at = 1; at < words.length; at += 1) {
    const place = startsPhrase(words, at, PLACE_INDEX);
    if (!place && !startsPhrase(words, at, STYLE_INDEX) && !ARTICLES.has(words[at].parts[0]) && !/^\d/.test(words[at].fold)) continue;
    let end = at;
    while (end > 1 && joins(words[end - 1]) && !LINKS.has(words[end - 1].fold)) end -= 1;
    if (canEnd(words, end, place)) return { end, place };
  }
  return null;
}

/**
 * How many words a person's name takes at the start: "Jean-Paul Exemple", "Anne & Luc Exemple", "Exemple & Modèle".
 * `told` says a first name or an "&" shows that it is one.
 */
function personalName(words: Word[]): { end: number; told: boolean } | null {
  let at = 0;
  while (at < words.length && (HOUSE_WORDS.has(words[at].fold) || joins(words[at]) && words[at].fold !== "&")) at += 1;
  const first = at;
  while (at < words.length && (isFirstName(words[at]) || at > first && words[at].fold === "&")) at += 1;
  let told = at > first;
  while (told && at < words.length && joins(words[at])) at += 1;
  if (told && at < words.length && startsPhrase(words, at, PLACE_INDEX) && canEnd(words, at, true)) return { end: at, told };
  at += 1;
  const adds = () => LINKS.has(words[at]?.fold) && at + 1 < words.length ? 2 : FAMILY_ENDINGS.has(words[at]?.fold) || words[at] && INITIALS.test(words[at].text) ? 1 : 0;
  for (let more = adds(); more > 0; more = adds()) { at += more; told ||= more === 2; }
  return canEnd(words, at) ? { end: at, told } : null;
}

export function splitProducers(texts: string[], known: string[] = []): ProducerSplit[] {
  const names = texts.map(nameOf);
  // What follows each beginning, across the whole list.
  const followers = new Map<string, Set<string>>();
  const repeats = new Map<string, number>();
  for (const { words } of names) {
    for (let end = 1; end <= Math.min(words.length, 8); end += 1) {
      const key = beginning(words, end);
      repeats.set(key, (repeats.get(key) ?? 0) + 1);
      const after = followers.get(key) ?? new Set<string>();
      after.add(words[end]?.fold ?? "");
      followers.set(key, after);
    }
  }
  const producers = new Set(known.map(foldName).filter(Boolean));
  const listed = (words: Word[]) => {
    for (let end = Math.min(words.length - 1, 8); end >= 1; end -= 1) if (producers.has(beginning(words, end)) && words[end].fold !== "&") return end;
    return null;
  };
  const found = names.map(({ words }): { end: number; sure: boolean } | null => {
    const already = listed(words);
    if (already !== null) return { end: already, sure: true };
    const differs = (end: number) => (followers.get(beginning(words, end))?.size ?? 0) > 1;
    let shared: number | null = null;
    for (let end = 1; end < Math.min(words.length, 8) && shared === null; end += 1) if (canEnd(words, end) && differs(end)) shared = end;
    const boundary = wordBoundary(words);
    const person = personalName(words);
    const nearest = Math.min(shared ?? Infinity, boundary?.end ?? Infinity);
    if (person?.told && person.end < nearest) {
      // One word between a name and a place is as likely a second surname as a wine.
      return boundary?.place && boundary.end === person.end + 1 ? { end: boundary.end, sure: false } : { end: person.end, sure: true };
    }
    if (shared !== null && shared === nearest) return { end: shared, sure: true };
    if (boundary !== null) return { end: boundary.end, sure: boundary.place || (repeats.get(beginning(words, boundary.end)) ?? 0) > 1 || person?.told === true && person.end === boundary.end };
    return null;
  });
  // A producer found for one wine settles the others that start the same way.
  names.forEach(({ words }, index) => { const split = found[index]; if (split?.sure) producers.add(beginning(words, split.end)); });
  const splits = names.map(({ words }, index) => {
    const split = found[index]?.sure ? found[index] : (() => {
      const already = listed(words);
      if (already !== null) return { end: already, sure: true };
      return found[index] ?? { end: personalName(words)?.end ?? 0, sure: false };
    })();
    const text = (part: Word[]) => part.map((word) => word.text).join(" ");
    // One name with nothing after it: both parts say the same, and a person decides.
    if (split.end === 0) return { producer: text(words), wine: text(words), sure: false };
    return { producer: text(words.slice(0, split.end)), wine: text(words.slice(split.end)), sure: split.sure };
  });
  return oneSpelling(splits);
}

/**
 * A producer written two ways ("Exemple & Modèle", "Exemple et Modele") becomes one: the way the list writes it most
 * often, or the one with more accents when it is even. Only accents, case and joining marks can differ.
 */
function oneSpelling(splits: ProducerSplit[]): ProducerSplit[] {
  const spellings = new Map<string, Map<string, number>>();
  for (const { producer } of splits) {
    const seen = spellings.get(foldName(producer)) ?? new Map<string, number>();
    spellings.set(foldName(producer), seen.set(producer, (seen.get(producer) ?? 0) + 1));
  }
  const accents = (text: string) => text.normalize("NFD").length - text.length;
  const chosen = new Map([...spellings].map(([key, seen]) => [key, [...seen].sort(([a, m], [b, n]) => n - m || accents(b) - accents(a) || (a < b ? -1 : 1))[0][0]]));
  return splits.map((split) => ({ ...split, producer: chosen.get(foldName(split.producer)) ?? split.producer }));
}
