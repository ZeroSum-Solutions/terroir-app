import { parseVolume } from "@/domains/setup/wine-csv";
import { withoutPack } from "./delivery-import";
import { canonicalIdentityOf, normalizeIdentityText, type LookupCandidate, type LookupPorts } from "./lookup";
import type { PilotScope } from "./types";

/**
 * Suggests approved catalog wines for the rows of a delivery list. A suggestion is a starting point for a person:
 * only a wine whose producer, name, vintage and size all agree, and which nothing else could also be, is marked
 * `preselected`. Everything the row does not say, or says differently, is named in `differs`.
 */
export const MAX_SUGGESTIONS = 3;
export const SUGGESTION_FIELDS = ["producer", "wine", "vintage", "size"] as const;
export type SuggestionField = typeof SUGGESTION_FIELDS[number];
export type RowSuggestion = {
  candidate: LookupCandidate; differs: SuggestionField[];
  /** False when the catalog lists the same wine more than once: nobody can tell which entry is meant. */
  confirmable: boolean;
};
export type RowMatch = { id: string; suggestions: RowSuggestion[]; /** The first suggestion agrees with the row in full. */ preselected: boolean };

type Entry = { candidate: LookupCandidate; producer: string[]; wine: string[]; names: Set<string>; label: string; confirmable: boolean };
type Vintage = { kind: "none" } | { kind: "non_vintage" } | { kind: "years"; years: number[] };
type Reading = { words: string[]; vintage: Vintage; volumeMl: number | null };

const MIN_NAME_SCORE = 0.5;
const USUAL_VOLUME_ML = 750;
/** Words that say nothing about which wine it is. */
const FILLER = new Set(["a", "and", "de", "del", "della", "des", "di", "du", "et", "l", "la", "le", "les", "of", "the", "y"]);
const PACKING = new Set(["bottle", "bottles", "bt", "btl", "btls", "case", "cases", "cs", "ml", "cl", "size"]);
const SHORT: Record<string, string> = { ch: "chateau", dom: "domaine", st: "saint", ste: "sainte" };
const BARE_VOLUMES = new Set([187, 375, 750, 1500, 3000]);
const VOLUME = /(?<![\d.,])(\d+(?:[.,]\d+)*)\s*(ml|cl|litres?|liters?|ltr|lt|l)(?![a-z])/gi;

function wordsOf(text: string): string[] {
  return normalizeIdentityText(text).split(" ").filter((word) => word !== "" && !FILLER.has(word)).map((word) => SHORT[word] ?? word);
}

/** What a supplier's own words say: the name, the vintage and the size, with bottles-per-case notation set aside. */
export function readRowText(input: string): Reading {
  let text = withoutPack(input);
  let volumeMl: number | null = null;
  const volumes: number[] = [];
  text = text.replace(VOLUME, (whole, amount: string, unit: string) => {
    const read = parseVolume(`${amount}${unit.toLowerCase().startsWith("l") ? "l" : unit}`);
    if (typeof read !== "number") return whole;
    volumes.push(read);
    return " ";
  });
  text = text.replace(/\b(half[\s-]bottle|half[\s-]btl|magnum)\b/gi, (word) => { volumes.push(/^magnum$/i.test(word) ? 1500 : 375); return " "; });
  text = text.replace(/\bn\s*\/\s*v\b|\bnon[\s-]?vintage\b/gi, " nv ");
  const years: number[] = [];
  let nonVintage = false;
  const words = wordsOf(text).filter((word) => {
    if (PACKING.has(word)) return false;
    if (word === "nv") { nonVintage = true; return false; }
    if (!/^\d+$/.test(word)) return true;
    const number = Number(word);
    if (word.length === 4 && number >= 1800 && number <= 2200) { years.push(number); return false; }
    if (volumes.length === 0 && BARE_VOLUMES.has(number)) { volumes.push(number); return false; }
    return true;
  });
  // Two different sizes in one row say nothing certain about either.
  if (new Set(volumes).size === 1) volumeMl = volumes[0];
  else if (volumes.length > 1) volumeMl = Number.NaN;
  return { words, volumeMl, vintage: years.length > 0 ? { kind: "years", years } : nonVintage ? { kind: "non_vintage" } : { kind: "none" } };
}

/** 1 for the same word, less for a shortened one ("cab" for "cabernet"), 0 otherwise. */
function likeness(word: string, other: string): number {
  if (word === other) return 1;
  const [short, long] = word.length < other.length ? [word, other] : [other, word];
  return short.length >= 3 && !/\d/.test(short) && long.startsWith(short) ? 0.7 : 0;
}
/** How much of one set of words another set says. Catalog words repeat a lot, so each comparison is remembered for the row. */
type Compare = { row: (words: string[]) => number; entry: (entry: Entry) => number };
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
    entry: ({ producer, wine }) => {
      let sum = 0;
      for (let index = 0; index < names.length; index += 1) {
        let value = 0;
        for (const word of producer) value = Math.max(value, pair(index, word));
        for (const word of wine) value = Math.max(value, pair(index, word));
        sum += value;
      }
      return names.length === 0 ? 1 : sum / names.length;
    },
  };
}

function vintageOf({ vintage }: Reading, entry: Entry): "same" | "unsaid" | "differs" {
  const { vintageKind, vintageYear } = entry.candidate;
  // A year can be part of the name ("1865 Cabernet"), so it says nothing about the vintage of that wine.
  const years = vintage.kind === "years" ? vintage.years.filter((year) => !entry.names.has(String(year))) : [];
  if (years.length > 0) return vintageKind === "year" && years.every((year) => year === vintageYear) ? "same" : "differs";
  if (vintage.kind === "non_vintage") return vintageKind === "non_vintage" ? "same" : "differs";
  return "unsaid";
}

type Scored = RowSuggestion & { score: number; label: string; unsaid: boolean };
function score(reading: Reading, compare: Compare, entry: Entry): Scored | null {
  const producer = compare.row(entry.producer);
  const wine = compare.row(entry.wine);
  const known = producer * 0.35 + wine * 0.4;
  if (known + 0.25 < MIN_NAME_SCORE) return null;
  const explained = compare.entry(entry);
  const name = known + explained * 0.25;
  if (name < MIN_NAME_SCORE) return null;
  const vintage = vintageOf(reading, entry);
  const { volumeMl } = entry.candidate;
  const size = reading.volumeMl === null ? (volumeMl === USUAL_VOLUME_ML ? "unsaid" : "differs") : reading.volumeMl === volumeMl ? "same" : "differs";
  const differs: SuggestionField[] = [];
  if (producer < 1) differs.push("producer");
  if (wine < 1 || explained < 1) differs.push("wine");
  // A list that leaves the vintage out may mean any year, so a dated wine is a question for the person.
  if (vintage === "differs" || vintage === "unsaid" && entry.candidate.vintageKind === "year") differs.push("vintage");
  if (size === "differs") differs.push("size");
  return { candidate: entry.candidate, confirmable: entry.confirmable, differs, label: entry.label, unsaid: vintage === "unsaid" || size === "unsaid",
    score: name + (vintage === "same" ? 0.12 : vintage === "unsaid" ? 0.04 : 0) + (size === "same" ? 0.08 : size === "unsaid" ? 0.04 : 0) };
}

function entriesOf(rows: LookupCandidate[]): Entry[] {
  const times = new Map<string, number>();
  for (const row of rows) times.set(row.canonicalIdentity, (times.get(row.canonicalIdentity) ?? 0) + 1);
  const seen = new Set<string>();
  // One entry stands for a wine that is listed twice, so its copies don't take the other suggestions' places.
  return rows.filter((row) => !seen.has(row.canonicalIdentity) && seen.add(row.canonicalIdentity)).map((candidate) => {
    const producer = wordsOf(candidate.producerName), wine = wordsOf(candidate.wineName);
    return { candidate, producer, wine, names: new Set([...producer, ...wine]),
      label: normalizeIdentityText(`${candidate.producerName} ${candidate.wineName}`), confirmable: times.get(candidate.canonicalIdentity) === 1 };
  });
}

function order(a: Scored, b: Scored): number {
  return b.score - a.score || a.differs.length - b.differs.length || (a.candidate.canonicalIdentity < b.candidate.canonicalIdentity ? -1 : 1);
}
function hasSibling(entries: Entry[], { label, candidate }: Scored): boolean {
  return entries.some((entry) => entry.label === label && entry.candidate !== candidate);
}

function rankSuggestions(row: { id: string; text: string }, entries: Entry[]): RowMatch {
  const reading = readRowText(row.text);
  // A year is only part of a name in the catalog's own words, so it counts towards a name but never needs explaining.
  const years = reading.vintage.kind === "years" ? reading.vintage.years.map(String) : [];
  if (reading.words.length === 0) return { id: row.id, preselected: false, suggestions: [] };
  const compare = comparing([...reading.words, ...years], reading.words);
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
  const preselected = best !== undefined && best === top[0] && agreeing === 1 && best.confirmable
    // With the vintage or size left out, another vintage or size of the same wine is just as likely.
    && !(best.unsaid && hasSibling(entries, best));
  return { id: row.id, preselected, suggestions: top.map(({ candidate, differs, confirmable }) => ({ candidate, differs, confirmable })) };
}

/** Reads the catalog once for the whole list, and never looks outside the scope the caller supplied. */
export async function matchDeliveryRows(query: { scope: PilotScope; rows: { id: string; text: string }[] }, ports: LookupPorts): Promise<RowMatch[]> {
  const rows = await ports.catalog.listApproved(query.scope);
  const entries = entriesOf(rows
    .filter((row) => row.businessId === query.scope.businessId && row.venueId === query.scope.venueId)
    .map((row) => ({ ...row, canonicalIdentity: canonicalIdentityOf(row) })));
  return query.rows.map((row) => rankSuggestions(row, entries));
}
