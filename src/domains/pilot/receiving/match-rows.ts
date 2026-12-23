import { parseVolume } from "@/domains/setup/wine-csv";
import { CASE_WORDS, VOLUME, withoutPack, type NamedColumns } from "./delivery-import";
import { canonicalIdentityOf, nameLetters, normalizeIdentityText, type LookupCandidate, type LookupPorts } from "./lookup";
import type { PilotScope } from "./types";

/**
 * Suggests approved catalog wines for the rows of a delivery list. A suggestion is a starting point for a person:
 * only a wine whose producer, name, vintage, size and package all agree, and which nothing else could also be, is marked
 * `preselected`. Everything the row does not say, or says differently, is named in `differs`.
 */
export const MAX_SUGGESTIONS = 3;
export const SUGGESTION_FIELDS = ["producer", "wine", "vintage", "size", "kind"] as const;
export type SuggestionField = typeof SUGGESTION_FIELDS[number];
export type RowSuggestion = {
  candidate: LookupCandidate; differs: SuggestionField[];
  /** False when the catalog lists the same wine more than once: nobody can tell which entry is meant. */
  confirmable: boolean;
};
export type RowMatch = { id: string; suggestions: RowSuggestion[]; /** The first suggestion agrees with the row in full. */ preselected: boolean };

/** `producer` and `wine` are given together, when the list has them in columns of their own. */
export type MatchQuestion = { id: string; text: string } & Partial<NamedColumns>;

type Entry = { candidate: LookupCandidate; /** The names in full, see `spelled`. */ full: NamedColumns; /** The same in one list. */ said: string[]; producer: string[]; wine: string[]; all: string[]; names: Set<string>; label: string; confirmable: boolean };
/** Everything the row says about each: two answers at once are kept, because then neither is certain. */
type Reading = { words: string[]; /** All that is left when the year, the size and the pack are set aside, see `spelled`. */ name: string; years: number[]; nonVintage: boolean; volumeMl: number | null; kinds: string[]; /** How often it says "case". */ cases: number };

const MIN_NAME_SCORE = 0.5;
const USUAL_VOLUME_ML = 750;
/** Words that say nothing about which wine it is. */
const FILLER = new Set(["a", "and", "de", "del", "della", "des", "di", "du", "et", "l", "la", "le", "les", "of", "the", "y"]);
const PACKING = new Set(["bottle", "bottles", "bt", "btl", "btls", "ml", "cl", "size"]);
const SHORT: ReadonlyMap<string, string> = new Map([["ch", "chateau"], ["dom", "domaine"], ["st", "saint"], ["ste", "sainte"]]);
const BARE_VOLUMES = new Set([187, 375, 750, 1500, 3000]);
/** "6x2000" or "12x1.5": the number after bottles per case is a size, even without its unit. */
const PACKED_SIZE = /(?<![\d.,])\d{1,2}\s*[x×]\s*(\d+(?:[.,]\d+)?)(?![\d.,]|\s*(?:ml|cl|litres?|liters?|ltr|lt|l)(?![a-z]))/gi;
const NAMED_SIZES: [RegExp, number][] = [[/\bdouble[\s-]+magnums?\b/gi, 3000], [/\bmagnums?\b/gi, 1500], [/\bhalf[\s-]+(?:bottles?|btls?)\b/gi, 375]];
/** "Can" and "keg" also start real names, so they count as a package only beside a size or at the very end. */
const KINDS: [RegExp, string][] = [
  [/\b(?:bag[\s-]+in[\s-]+box|bib)\b/gi, "bag_in_box"], [/(?<=\d\s*(?:ml|cl|l)\s+)cans?\b|\bcans?(?=\s+\d)|\bcans?\s*$/gi, "can"],
  [/(?<=\d\s*(?:ml|cl|l)\s+)kegs?\b|\bkegs?(?=\s+\d)|\bkegs?\s*$/gi, "keg"], [/\b(?:bottles?|btls?|bt)\b/gi, "bottle"],
];

function wordsOf(text: string): string[] {
  return normalizeIdentityText(text).split(" ").filter((word) => word !== "" && !FILLER.has(word)).map((word) => SHORT.get(word) ?? word);
}

/** Every word of a name, small words and other scripts too, with only the usual short forms written out: "Casa" with "Del Sol" is not "Casa Del" with "Sol", nor "Casa" with "Sol". */
const spelled = (name: string) => nameLetters(name).split(" ").map((word) => SHORT.get(word) ?? word);
const fullNames = ({ producer, wine }: NamedColumns): NamedColumns => ({ producer: spelled(producer).join(" "), wine: readRowText(wine).name });
/** A list can repeat the producer in its wine column. */
const sameWine = (row: NamedColumns, listed: NamedColumns) => row.wine === listed.wine || row.wine === `${listed.producer} ${listed.wine}`;
/** Whether the names of a list's own columns are those of a listed wine, in full and apart. */
export function sameNames(row: NamedColumns, listed: NamedColumns): boolean {
  const names = fullNames(row), other = fullNames(listed);
  return names.producer === other.producer && sameWine(names, other);
}
/** Without columns, in any order: the row says every word of the name, and no other. It may leave a small word out. */
const sameWords = (row: string[], listed: string[]) => row.every((word) => listed.includes(word)) && listed.every((word) => FILLER.has(word) || row.includes(word));

/** What a supplier's own words say: the name, the vintage and the size, with bottles-per-case notation set aside. */
export function readRowText(input: string): Reading {
  const volumes: number[] = [], years: number[] = [], kinds: string[] = [];
  let nonVintage = false, cases = 0;
  let text = input.replace(PACKED_SIZE, (whole, amount: string) => {
    const read = parseVolume(amount);
    if (typeof read !== "number") return whole;
    volumes.push(read);
    return " ";
  });
  // Before the sizes go, because a size is what tells a can from a name.
  for (const [pattern, kind] of KINDS) if (text.replace(pattern, "") !== text) kinds.push(kind);
  for (const [pattern, volume] of NAMED_SIZES) text = text.replace(pattern, () => { volumes.push(volume); return " "; });
  for (const [pattern] of KINDS) text = text.replace(pattern, " ");
  text = withoutPack(text).replace(VOLUME, (whole, amount: string, unit: string) => {
    const read = parseVolume(`${amount}${unit.toLowerCase().startsWith("l") ? "l" : unit}`);
    if (typeof read !== "number") return whole;
    volumes.push(read);
    return " ";
  }).replace(/\bn\s*\/\s*v\b|\bnon[\s-]?vintage\b/gi, " nv ");
  const isYear = (word: string) => /^\d{4}$/.test(word) && Number(word) >= 1800 && Number(word) <= 2200;
  const words = wordsOf(text).filter((word) => {
    if (PACKING.has(word)) return false;
    if (CASE_WORDS.has(word)) { cases += 1; return false; }
    if (word === "nv") { nonVintage = true; return false; }
    if (!/^\d+$/.test(word)) return true;
    const number = Number(word);
    if (isYear(word)) { years.push(number); return false; }
    if (volumes.length === 0 && BARE_VOLUMES.has(number)) { volumes.push(number); return false; }
    return true;
  });
  const name = spelled(text).filter((word) => !PACKING.has(word) && !CASE_WORDS.has(word) && word !== "nv" && !isYear(word) && !(BARE_VOLUMES.has(Number(word)) && volumes.includes(Number(word)))).join(" ");
  // Two different sizes in one row say nothing certain about either.
  return { words, name, years, nonVintage, kinds, cases, volumeMl: volumes.length === 0 ? null : new Set(volumes).size === 1 ? volumes[0] : Number.NaN };
}

/** 1 for the same word, less for a shortened one ("cab" for "cabernet"), 0 otherwise. */
function likeness(word: string, other: string): number {
  if (word === other) return 1;
  const [short, long] = word.length < other.length ? [word, other] : [other, word];
  return short.length >= 3 && !/\d/.test(short) && long.startsWith(short) ? 0.7 : 0;
}
/** How much of one set of words another set says. Catalog words repeat a lot, so each comparison is remembered for the row. */
type Compare = { /** How much of these catalog words the row says. */ row: (words: string[]) => number; /** How much of the row these catalog words say. */ said: (words: string[]) => number };
function comparing(said: string[], names: string[]): Compare {
  const best = new Map<string, number>();
  const seen = names.map(() => new Map<string, number>());
  const bestOf = (word: string) => {
    let value = best.get(word);
    if (value === undefined) { value = 0; for (const other of said) value = Math.max(value, likeness(word, other)); best.set(word, value); }
    return value;
  };
  const pair = (index: number, word: string) => {
    let value = seen[index].get(word);
    if (value === undefined) { value = likeness(names[index], word); seen[index].set(word, value); }
    return value;
  };
  return {
    row: (words) => { let sum = 0; for (const word of words) sum += bestOf(word); return words.length === 0 ? 1 : sum / words.length; },
    said: (words) => {
      let sum = 0;
      for (let index = 0; index < names.length; index += 1) {
        let value = 0;
        for (const word of words) value = Math.max(value, pair(index, word));
        sum += value;
      }
      return names.length === 0 ? 1 : sum / names.length;
    },
  };
}

type Said = "same" | "unsaid" | "differs";
function vintageOf({ years, nonVintage }: Reading, entry: Entry): Said {
  const { vintageKind, vintageYear } = entry.candidate;
  // A year can be part of the name ("1865 Cabernet"): the name uses it up once, and it then says nothing about the vintage.
  const used = new Set<number>();
  const left = years.filter((year) => !entry.names.has(String(year)) || used.has(year) || !used.add(year));
  if (nonVintage) return years.length === 0 && vintageKind === "non_vintage" ? "same" : "differs";
  if (left.length > 0) return vintageKind === "year" && left.every((year) => year === vintageYear) ? "same" : "differs";
  // The used-up year may have been meant as the vintage, and no second year settles it.
  return used.size > 0 ? "differs" : "unsaid";
}
/** What a list leaves out is the usual 750 ml bottle; anything else has to be said. */
function sizeOf({ volumeMl }: Reading, { candidate }: Entry): Said {
  if (volumeMl === null) return candidate.volumeMl === USUAL_VOLUME_ML ? "unsaid" : "differs";
  return volumeMl === candidate.volumeMl ? "same" : "differs";
}
function kindOf({ kinds, cases }: Reading, { candidate, all }: Entry): Said {
  // "Case" that is not in the wine's own name may be what the number counts.
  if (cases > all.filter((word) => CASE_WORDS.has(word)).length) return "differs";
  if (kinds.length === 0) return candidate.packageKind === "bottle" ? "unsaid" : "differs";
  return kinds.every((kind) => kind === candidate.packageKind) ? "same" : "differs";
}

type Scored = RowSuggestion & { score: number; label: string; unsaid: boolean; kindUnsaid: boolean };
/** `producer` and `wine` are set when the list has them in columns of their own. */
type Comparisons = { all: Compare; producer: Compare | null; wine: Compare | null; full: NamedColumns | null; said: string[] };
function score(reading: Reading, compare: Comparisons, entry: Entry): Scored | null {
  const producer = (compare.producer ?? compare.all).row(entry.producer);
  const wine = (compare.wine ?? compare.all).row(entry.wine);
  const known = producer * 0.35 + wine * 0.4;
  if (known + 0.25 < MIN_NAME_SCORE) return null;
  const explained = compare.all.said(entry.all);
  const name = known + explained * 0.25;
  if (name < MIN_NAME_SCORE) return null;
  const vintage = vintageOf(reading, entry), size = sizeOf(reading, entry), kind = kindOf(reading, entry);
  const differs: SuggestionField[] = [];
  if (producer < 1 || compare.full && compare.full.producer !== entry.full.producer) differs.push("producer");
  if (wine < 1 || explained < 1 || !(compare.full ? sameWine(compare.full, entry.full) : sameWords(compare.said, entry.said))) differs.push("wine");
  // A list that leaves the vintage out may mean any year, so a dated wine is a question for the person.
  if (vintage === "differs" || vintage === "unsaid" && entry.candidate.vintageKind === "year") differs.push("vintage");
  if (size === "differs") differs.push("size");
  if (kind === "differs") differs.push("kind");
  return { candidate: entry.candidate, confirmable: entry.confirmable, differs, label: entry.label, unsaid: vintage === "unsaid" || size === "unsaid", kindUnsaid: kind === "unsaid",
    score: name + (vintage === "same" ? 0.12 : vintage === "unsaid" ? 0.04 : 0) + (size === "same" ? 0.08 : size === "unsaid" ? 0.04 : 0) };
}

function entriesOf(rows: LookupCandidate[]): Entry[] {
  const times = new Map<string, number>();
  for (const row of rows) times.set(row.canonicalIdentity, (times.get(row.canonicalIdentity) ?? 0) + 1);
  const seen = new Set<string>();
  // One entry stands for a wine that is listed twice, so its copies don't take the other suggestions' places.
  return rows.filter((row) => !seen.has(row.canonicalIdentity) && seen.add(row.canonicalIdentity)).map((candidate) => {
    const producer = wordsOf(candidate.producerName), wine = wordsOf(candidate.wineName);
    const all = [...producer, ...wine];
    return { candidate, full: fullNames({ producer: candidate.producerName, wine: candidate.wineName }), said: readRowText(`${candidate.producerName} ${candidate.wineName}`).name.split(" "), producer, wine, all, names: new Set(all),
      label: [...new Set(all)].sort().join(" "), confirmable: times.get(candidate.canonicalIdentity) === 1 };
  });
}

function order(a: Scored, b: Scored): number {
  return b.score - a.score || a.differs.length - b.differs.length || (a.candidate.canonicalIdentity < b.candidate.canonicalIdentity ? -1 : 1);
}
/** With the vintage or size left out, another vintage or size of the same wine is just as likely; so is another package of the same size. */
function hasSibling(entries: Entry[], { label, candidate, unsaid, kindUnsaid }: Scored): boolean {
  return entries.some((entry) => entry.label === label && entry.candidate !== candidate && (unsaid || kindUnsaid && entry.candidate.packageKind !== candidate.packageKind
    && entry.candidate.volumeMl === candidate.volumeMl && entry.candidate.vintageKind === candidate.vintageKind && entry.candidate.vintageYear === candidate.vintageYear));
}
function compareWords({ words, years, cases }: Reading): Compare {
  // A year or "case" is only part of a name in the catalog's own words, so it counts towards a name but never needs explaining.
  return comparing([...words, ...years.map(String), ...(cases > 0 ? CASE_WORDS : [])], words);
}

function rankSuggestions(row: MatchQuestion, entries: Entry[]): RowMatch {
  const reading = readRowText(row.text);
  if (reading.words.length === 0) return { id: row.id, preselected: false, suggestions: [] };
  const named = row.producer?.trim() && row.wine?.trim() ? { producer: row.producer, wine: row.wine } : null;
  const compare: Comparisons = { all: compareWords(reading), producer: named && compareWords(readRowText(named.producer)), wine: named && compareWords(readRowText(named.wine)), full: named && fullNames(named), said: reading.name.split(" ") };
  const top: Scored[] = [];
  let best: Scored | undefined;
  let agreeing = 0;
  for (const entry of entries) {
    const item = score(reading, compare, entry);
    if (!item) continue;
    if (item.differs.length === 0) { agreeing += 1; best = item; }
    const place = top.findIndex((other) => order(item, other) < 0);
    if (place >= 0) top.splice(place, 0, item);
    else if (top.length < MAX_SUGGESTIONS) top.push(item);
    if (top.length > MAX_SUGGESTIONS) top.pop();
  }
  const preselected = best !== undefined && best === top[0] && agreeing === 1 && best.confirmable && !hasSibling(entries, best);
  return { id: row.id, preselected, suggestions: top.map(({ candidate, differs, confirmable }) => ({ candidate, differs, confirmable })) };
}

/** Reads the catalog once for the whole list, and never looks outside the scope the caller supplied. */
export async function matchDeliveryRows(query: { scope: PilotScope; rows: MatchQuestion[] }, ports: LookupPorts): Promise<RowMatch[]> {
  const rows = await ports.catalog.listApproved(query.scope);
  const entries = entriesOf(rows
    .filter((row) => row.businessId === query.scope.businessId && row.venueId === query.scope.venueId)
    .map((row) => ({ ...row, canonicalIdentity: canonicalIdentityOf(row) })));
  return query.rows.map((row) => rankSuggestions(row, entries));
}
