import { NEGATION_PHRASES } from "@/lib/wine-intelligence/assistant-lexicon";
import { ALSO_OTHER_WORDS, FAMILIES, GRAPES } from "./grape-names";
import { hasPhrase, plainText } from "./name-match";

const NAMES = new Map(GRAPES.flatMap(names => names.map(name => [name, names[0]] as const)));
const FAMILY = new Map(FAMILIES.flatMap(names => names.map(name => [name, names[0]] as const)));
/** "Moscato" and "muscat" are one shared name, so either finds what the other does. */
const familyNames = (name: string) => FAMILIES.find(names => names.includes(name)) ?? [name];
const namesOf = new Map(GRAPES.map(names => [names[0], names] as const));
/** Longest first, so "grenache blanc" is read before "grenache". */
const BY_LENGTH = [...NAMES, ...FAMILY].map(([name, key]) => ({ name, key, words: name.split(" ") })).sort((a, b) => b.words.length - a.words.length);
/** Grape names a search can always ask for, recorded or not. */
export const SEARCHABLE_GRAPES: readonly string[] = [...NAMES.keys()].filter(name => !ALSO_OTHER_WORDS.has(name));

/** Words beside a grape name that can't hide another grape. A colour is not one: Grenache Blanc is not Grenache. */
const DESCRIBES = new Set(["old", "vine", "vines", "bush", "vieilles", "vignes", "grape", "grapes", "variety", "varietal", "single", "pure", "organic", "de", "and"]);
/** Words that say other grapes may be there too, or that none was named. */
const VAGUE = new Set([
  "blend", "blends", "blended", "mix", "mixed", "field", "various", "varieties", "varietals", "other", "others", "unknown", "mostly", "mainly",
  "plus", "etc", "gsm", "meritage", "assemblage", "cuvee", "red", "white", "rose", "sweet", "dry", "local", "native", "indigenous",
  "tbd", "tbc", "none", "pending", "see", "label", "blanc", "blanco", "bianco", "gris", "noir", "nero", "rouge", "tinto", "tinta",
]);
/** An entry with one of these may deny or doubt the grape it names, so it never counts as naming it. */
const DENIES_OR_DOUBTS = new Set([
  ...NEGATION_PHRASES.filter(phrase => !phrase.includes(" ")), "other", "rather", "but", "non", "never", "nor", "neither", "free", "zero", "nil", "sans", "ohne", "kein", "senza", "sin",
  "maybe", "perhaps", "possibly", "probably", "unconfirmed", "unsure", "or", "like", "style",
]);
const NONE_OF_IT = /(?:^|[^\d.,])0+(?:[.,]0+)?\s*(?:%|percent|per cent)/i;

export type NamedGrape = { /** The name that stands for the grape. */ key: string; /** The name used here, in plain letters. */ name: string; /** As written, without what stands around it. */ shown: string };
/** One recorded grape entry, read. `clear` is false when it may hold a grape this can't name. */
export type GrapeReading = { text: string; words: string[]; named: NamedGrape[]; clear: boolean };

type Token = { word: string; typed: string };
/** The words of an entry beside the way each was written, and whether every letter could be read. */
function readTokens(text: string): { tokens: Token[]; unread: boolean } {
  let unread = false;
  const tokens = (text.match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? []).flatMap(typed => {
    const word = plainText(typed);
    // Chinese or Greek letters disappear when a name is made plain. What they said is not known.
    if (!word || word.includes(" ") || /[^a-z0-9'’]/.test(typed.replace(/[ßẞ]/g, "ss").replace(/œ/gi, "oe").replace(/æ/gi, "ae").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase())) unread = true;
    return word && !/^\d+$/.test(word) ? [{ word, typed }] : [];
  });
  return { tokens, unread };
}

/** Reads free text such as "Syrah 100%" or "60% Syrah / 40% Merlot". */
export function readGrape(text: string): GrapeReading {
  const { tokens, unread } = readTokens(text);
  const words = tokens.map(t => t.word);
  if (text.includes("?") || NONE_OF_IT.test(text) || words.some(word => DENIES_OR_DOUBTS.has(word))) return { text, words, named: [], clear: false };
  const found: Array<NamedGrape & { at: number }> = [];
  const rest: Array<string | null> = [...words];
  for (const { name, key, words: parts } of BY_LENGTH) {
    for (let at = 0; at < rest.length; at++) {
      if (!parts.every((part, i) => rest[at + i] === part)) continue;
      if (!found.some(f => f.key === key)) found.push({ key, name, shown: tokens.slice(at, at + parts.length).map(t => t.typed).join(" "), at });
      rest.fill(null, at, at + parts.length);
    }
  }
  const extra = rest.filter(word => word !== null && !DESCRIBES.has(word));
  if (!found.length && words.length) return { text, words, named: [{ key: words.join(" "), name: words.join(" "), shown: tokens.map(t => t.typed).join(" ") }], clear: false };
  const named = found.sort((a, b) => a.at - b.at).map(({ key, name, shown }) => ({ key, name, shown }));
  return { text, words, named, clear: named.length > 0 && !extra.length && !unread };
}

/** The grapes in this entry that the asked names mean. "Cabernet" means either Cabernet. */
export function askedGrapes(entry: GrapeReading, asked: readonly string[]): NamedGrape[] {
  return entry.named.filter(({ key, name }) => asked.some(want => {
    const known = NAMES.get(want);
    if (known) return known === key;
    return [name, key, ...namesOf.get(key) ?? []].some(own => familyNames(want).some(part => hasPhrase(own.split(" "), part)));
  }));
}

/** Whether this entry can be trusted to say that none of the asked grapes is there: every part of it is a grape we know, and none may be meant. */
export function rulesOutGrapes(entry: GrapeReading, asked: readonly string[]): boolean {
  return entry.clear && !entry.named.some(({ key, name }) => asked.some(want => {
    const wanted = namesOf.get(NAMES.get(want) ?? "") ?? [want];
    // "Pinot" may be Pinot Noir, and someone who refuses Grenache may mean Grenache Blanc too.
    return FAMILY.has(name) && wanted.some(own => hasPhrase(own.split(" "), key)) || hasPhrase(name.split(" "), want);
  }));
}

/** Whole recorded names, and the single words in them, that a search may use to ask for a grape. */
export function grapeVocabulary(entries: Iterable<string>, isTaken: (word: string) => boolean): { names: string[]; parts: string[] } {
  const names = new Set<string>(), parts = new Set<string>();
  for (const text of entries) {
    const usable = (word: string) => word.length > 2 && !VAGUE.has(word) && !DENIES_OR_DOUBTS.has(word) && !DESCRIBES.has(word) && !isTaken(word);
    for (const { name } of readGrape(text).named) {
      const words = name.split(" ");
      // "Not Sweet" or "Red Blend" typed into the grape field must not change what those words mean.
      if (words.every(usable)) names.add(name);
      for (const word of words) if (usable(word) && !names.has(word)) parts.add(word);
    }
  }
  return { names: [...names], parts: [...parts] };
}
