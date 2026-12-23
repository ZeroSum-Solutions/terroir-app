import { NEGATION_PHRASES, normalize } from "@/lib/wine-intelligence/assistant-lexicon";
import { hasPhrase, isOneLetterSlip } from "./name-match";

/** Names for the same grape sit on one line, so asking for one finds the other. The first name stands for the grape. */
export const COMMON_GRAPES: ReadonlyArray<readonly string[]> = [
  ["cabernet sauvignon"], ["cabernet franc"], ["merlot"], ["pinot noir"], ["syrah", "shiraz"], ["grenache", "garnacha"],
  ["mourvedre", "monastrell"], ["malbec"], ["zinfandel", "primitivo"], ["tempranillo"], ["sangiovese"], ["nebbiolo"], ["barbera"],
  ["gamay"], ["carmenere"], ["chardonnay"], ["sauvignon blanc"], ["pinot gris", "pinot grigio"], ["pinot blanc", "pinot bianco"],
  ["riesling"], ["chenin blanc"], ["semillon"], ["viognier"], ["gewurztraminer"], ["albarino", "alvarinho"], ["gruner veltliner"],
];
/** Longest first, so "grenache blanc" would be read before "grenache". */
const BY_LENGTH = COMMON_GRAPES.flatMap(names => names.map(name => ({ words: name.split(" "), key: names[0] }))).sort((a, b) => b.words.length - a.words.length);

/** Words that only describe a grape name and never hide another grape. */
const DESCRIBES = new Set(["blanc", "blanco", "gris", "noir", "rouge", "tinto", "tinta", "old", "vine", "vines", "grape", "grapes", "variety", "de", "and"]);
/** Words that say other grapes may be there too, or that none was named. */
const VAGUE = new Set([
  "blend", "blends", "blended", "mix", "mixed", "field", "various", "varieties", "varietals", "other", "others", "unknown", "mostly", "mainly",
  "plus", "etc", "gsm", "meritage", "assemblage", "cuvee", "red", "white", "rose", "sweet", "dry", "local", "native", "indigenous",
  ...NEGATION_PHRASES.flatMap(p => p.split(" ")),
]);

/** One recorded grape entry, read. `clear` is false when it may hold a grape this can't name. */
export type GrapeReading = { text: string; words: string[]; keys: string[]; clear: boolean };

/** Reads free text such as "Syrah 100%" or "60% Syrah / 40% Merlot". */
export function readGrape(text: string): GrapeReading {
  const words = normalize(text).split(" ").filter(word => word && !/^\d+$/.test(word));
  const keys: string[] = [];
  let rest = [...words];
  for (const name of BY_LENGTH) {
    const at = rest.findIndex((_word, i) => name.words.every((part, j) => rest[i + j] === part));
    if (at < 0) continue;
    if (!keys.includes(name.key)) keys.push(name.key);
    rest = [...rest.slice(0, at), "", ...rest.slice(at + name.words.length)];
  }
  const extra = rest.filter(word => word && !DESCRIBES.has(word));
  // An unusual grape is a clear name when the entry is plain letters and nothing else was recognised in it.
  const plainName = !keys.length && extra.length > 0 && /^[\p{L}\p{M}\s'’.-]+$/u.test(text) && extra.every(word => word.length > 1 && !VAGUE.has(word));
  if (!keys.length && words.length) keys.push(words.join(" "));
  return { text, words, keys, clear: plainName || words.length > 0 && !extra.length };
}

/** The grapes in this entry that the asked names mean. "Cabernet" means either Cabernet. */
export function askedGrapes(entry: GrapeReading, asked: readonly string[]): string[] {
  const found = asked.filter(name => hasPhrase(entry.words, name));
  if (!found.length) return [];
  const named = entry.keys.filter(key => {
    const names = COMMON_GRAPES.find(list => list[0] === key) ?? [key];
    return names.some(name => found.some(phrase => hasPhrase(name.split(" "), phrase)));
  });
  return named.length ? named : found;
}

/** Whether this entry can be trusted to say that none of the asked grapes is there. */
export const rulesOutGrapes = (entry: GrapeReading, asked: readonly string[]) =>
  entry.clear && !asked.some(name => name.split(" ").some(part => entry.words.some(word => word.length > 4 && isOneLetterSlip(part, word))));

/** Whole recorded names, and the single words in them, that a search may use to ask for a grape. */
export function grapeVocabulary(entries: Iterable<string>, isTaken: (word: string) => boolean): { names: string[]; parts: string[] } {
  const names = new Set<string>(), parts = new Set<string>();
  for (const text of entries) {
    const { words, keys } = readGrape(text);
    const usable = (word: string) => word.length > 2 && !VAGUE.has(word) && !DESCRIBES.has(word) && !isTaken(word);
    for (const word of words) if (usable(word)) parts.add(word);
    // "Not Sweet" or "Red Blend" typed into the grape field must not change what those words mean.
    for (const key of keys) if (key.split(" ").every(usable)) names.add(key);
  }
  return { names: [...names], parts: [...parts] };
}
