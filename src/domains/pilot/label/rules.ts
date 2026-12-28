import { NAME_FORBIDDEN } from "@/domains/pilot/people/port";
import { FIND_TEXT_MAX, type Fit, type FoundWine, type Vintage, type WinesQuery } from "@/domains/pilot/wines/port";
import { isOneLetterSlip } from "@/domains/wine-knowledge/name-match";

import type { LabelMatch, MatchConfidence } from "./port";

/** How words from a label are compared with a wine. Plain functions, so the fake and the real adapter decide alike. */

/** A short list: more would hide that nothing fits well. */
export const LABEL_MATCHES_MAX = 5;

/** Words that say little about which wine it is. No single letters: a "Cuvée A" can stand beside a "Cuvée E". */
const SMALL = new Set("and da de del della des di do dos du et la las le les lo los of the und van von".split(" "));
/** Letters that Unicode doesn't take apart into a plain one and a mark. */
const PLAIN: Record<string, string> = { ß: "ss", æ: "ae", œ: "oe", ø: "o", ł: "l", đ: "d", ı: "i" };

const plain = (text: string) => text.replace(/[™℠]/g, " ").normalize("NFKD").toLowerCase().replace(/[\u0300-\u036f]/g, "")
  .replace(/[ßæœøłđı]/g, (letter) => PLAIN[letter]).replace(/(?<=l)·(?=l)/g, "");
const split = (text: string) => text.split(/[^\p{L}\p{M}\p{N}]+/u).filter((word) => word !== "");
/** Without case, accents and punctuation. Letters of other alphabets stay as they are. */
export const allWordsOf = (text: string): string[] => split(plain(text));
const spelled = (text: string) => allWordsOf(text).join(" ");
/**
 * "Non-Vintage" and "N.V." as one word, or their "vintage" and "V" would name the house's vintage wine and its "Cuvée V". Not the
 * N.V. in longer initials.
 */
const short = (text: string) =>
  text.replace(/(?<![\p{L}\p{N}]|\p{L}[./])(?:non[\s\p{Pd}]*vintage|n[./]v)(?![\p{L}\p{N}]|[./]\p{L})/giu, "NV");
/** The words that tell wines apart: without small ones and the d' or l' before a name, and with a word as often as it is there. */
export const wordsOf = (text: string): string[] =>
  split(plain(short(text)).replace(/(^|[^\p{L}])[dl]['\u2019]/gu, "$1")).filter((word) => !SMALL.has(word));

/** One piece of the words, with whatever signs stand around it: "2019", "(2019).", "2019er", "2019年", "NV.". */
function vintageOf(part: string): Vintage | null {
  const bare = part.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "").normalize("NFKC");
  if (/^nv$/i.test(bare)) return "non_vintage";
  const year = /^((?:18|19|20)\d\d)(?:er|年)?$/i.exec(bare);
  return year ? Number(year[1]) : null;
}
const partsOf = (words: string) => short(words).split(/[\s,;()|·•、，；（）]+/u).filter(Boolean);
/** Every vintage that the words could mean, each once. */
const vintagesIn = (words: string) => [...new Set(partsOf(words).map(vintageOf).filter((vintage) => vintage !== null))];

/**
 * Takes the vintage out of the words: a page that lacks this year is still the page. Only when there is one and other words
 * are left. Otherwise nobody knows yet which year is meant, and all words stay.
 */
export function splitVintage(words: string): { text: string; vintage: Vintage | null } {
  const given = vintagesIn(words);
  const text = partsOf(words).filter((part) => vintageOf(part) === null).join(" ");
  return given.length === 1 && wordsOf(text).length > 0 ? { text, vintage: given[0] } : { text: words, vintage: null };
}

export type LabelLookup = Extract<WinesQuery, { view: "find" }> & { text: string };
/**
 * What to ask Wines' `find` for these words: two lookups, or four when a vintage was taken out, because a wine can be called
 * "1842". Pages and catalogs apart, or twenty pages that half fit would hide the one entry that fits whole.
 */
export const lookupsFor = (words: string): LabelLookup[] => [...new Set([splitVintage(words).text, words])]
  .flatMap((text) => (["page", "catalog"] as const).map((from) => ({ view: "find" as const, text, from })));

/** Spaces of every kind, control characters and the letters that show nothing. (`\s` also holds U+FEFF, which is a hidden mark.) */
const BLANK = /[\s\u0000-\u001f\u007f-\u009f\u115f\u1160\u2800\u3164\uffa0]+/gu;
/** Marks that show nothing, but not the two that join or part letters in some alphabets. */
const HIDDEN = new RegExp(`${NAME_FORBIDDEN.source}|\\u034f|(?![\\u200c\\u200d])\\p{Cf}`, "gu");
/**
 * What a reader gave, in one line that fits the field, or null when no letter or number is in it. Cut between words. Without
 * marks that show nothing: the person could not correct what they don't see.
 */
export function tidyReading(text: string): string | null {
  const line = text.toWellFormed().replace(/\ufeff/g, "").replace(BLANK, " ").replace(HIDDEN, "").replace(/ +/g, " ").trim();
  if (!/[\p{L}\p{N}]/u.test(line)) return null;
  if (line.length <= FIND_TEXT_MAX) return line;
  const cut = line.slice(0, FIND_TEXT_MAX + 1).lastIndexOf(" ");
  return (cut > 0 ? line.slice(0, cut) : line.slice(0, FIND_TEXT_MAX)).toWellFormed();
}

/** The same word, or one letter apart: wrong, missing, extra or swapped. Never for a number: another year is another wine. */
const isNear = (one: string, other: string) => one === other
  || (/^\p{L}{5,}$/u.test(one) && /^\p{L}{5,}$/u.test(other) && isOneLetterSlip(one, other));
/** How many of these words, each once, stand among the others. */
const near = (words: readonly string[], others: readonly string[]) =>
  [...new Set(words)].filter((word) => others.some((other) => isNear(word, other))).length;
const all = (words: readonly string[], others: readonly string[]) => words.length > 0 && words.every((word) => others.includes(word));
const times = (word: string, words: readonly string[]) => words.filter((one) => one === word).length;

export const keyOf = (wine: FoundWine) => (wine.from === "page" ? wine.wineId : `${wine.entry.catalog}/${wine.entry.entryId}`);
const FIT_ORDER: readonly Fit[] = ["exact", "close", "part"];
export const fitRank = ({ fit }: FoundWine) => FIT_ORDER.indexOf(fit ?? "part");
const CONFIDENCE_ORDER: readonly MatchConfidence[] = ["likely", "possible", "unsure"];

/**
 * Whether two wines can't be the same one, as far as the lists say. A country that somebody typed in another language counts as
 * another, which only costs the word "likely". Regions don't count: one list says Bordeaux where another says Pauillac. Nor
 * does the "les" of a wine's name.
 */
const SAYS: readonly ((wine: FoundWine) => string | null)[] = [
  ({ producer, name }) => `${spelled(producer)}/${wordsOf(name).join(" ")}`, ({ style }) => style, ({ country }) => country && spelled(country),
];
const differ = (wines: readonly FoundWine[]) => SAYS.some((say) => new Set(wines.map(say).filter(Boolean)).size > 1);

/** Each word with a space on both sides, so that whole words are found in it. */
const spaced = (words: readonly string[]) => words.map((word) => ` ${word} `).join("");

/** What the words say about one wine. */
function compare(words: string, wine: FoundWine) {
  const said = wordsOf(words);
  const [producer, name, places] = [wine.producer, wine.name, `${wine.region ?? ""} ${wine.country ?? ""}`].map(wordsOf);
  const named = [...producer, ...name];
  // A word that both names hold has to be there twice, or "Château Fictif Blanc" would name the white wine of that estate. Not
  // when the wine's name repeats its producer's.
  const both = all(producer, name) ? name : named;
  const complete = all(producer, said) && all(name, said) && both.every((word) => times(word, said) >= times(word, both));
  // The other way round, "Fictif Blanc Réserve Blanc" is not the Réserve of Fictif Blanc: the second Blanc says something else.
  // A label may repeat a name, though, so what is left without the names counts.
  const left = [producer, name].sort((one, other) => other.length - one.length)
    .reduce((text, names) => text.replaceAll(spaced(names), ""), spaced(said)).split(/ +/);
  const tooOften = both.some((word) => times(word, said) > times(word, both) && times(word, left) > times(word, places));
  // A year in the wine's own name is not its vintage.
  const years = vintagesIn(words).filter((vintage) => !named.includes(String(vintage)));
  return {
    wine, vintage: years.length === 1 ? years[0] : null, named,
    /** The words name all of it. */
    complete,
    /** And it explains all of them. */
    whole: complete && wine.fit === "exact" && !tooOften,
    /** The producer is there. */
    estate: producer.length > 0 && near(producer, said) === new Set(producer).size,
    /** And is there to the letter, in one piece, with every "le" and l'. */
    exactEstate: ` ${spelled(words)} `.includes(` ${spelled(wine.producer)} `),
    explained: near(said, [...named, ...places]),
    share: named.length === 0 ? 0 : near(named, said) / new Set(named).size,
  };
}
type Row = ReturnType<typeof compare>;

/**
 * The one row that may be called likely, or null when the words don't settle it. A page stands before catalog entries that fit
 * whole too, because an entry is often the same wine again.
 */
function settle(rows: readonly Row[]): Row | null {
  const isPage = ({ wine }: Row) => wine.from === "page";
  const whole = rows.filter((row) => row.whole);
  const pages = whole.filter(isPage);
  const first = pages.length === 1 ? pages[0] : whole.length === 1 ? whole[0] : null;
  if (!first) return null;
  // The red and the white of an estate are often called the same, and one page can lack the place or the grape that the label
  // prints. So whatever has the same names can be the right one too, unless only the first one's estate is there to the letter.
  // Somebody who added a second page with these names said that it is another wine.
  const rivals = rows.filter((row) => row.whole || (row.complete && all(first.named, row.named) && (row.exactEstate || !first.exactEstate)));
  if (rivals.filter(isPage).length > 1 || differ(rivals.map(({ wine }) => wine))) return null;
  // Another wine explains even more, such as a year that is part of its name. Or another estate is on the label to the letter,
  // and this one only without its "le" or l'.
  return rows.some((row) => row.explained > first.explained || (row.exactEstate && !first.exactEstate)) ? null : first;
}

/**
 * The matches to show for these words, from all that Wines' `find` gave for `lookupsFor(words)`.
 * `fit` says whether every word that was looked for belongs to the wine. The other way round is checked here: whether the words
 * name all of the wine. Both are needed, or "Syrah" would be a likely match for every Syrah there is.
 */
export function matchWines(words: string, wines: readonly FoundWine[]): LabelMatch[] {
  // Two lookups can give the same wine. The better fit counts.
  const once = new Map<string, FoundWine>();
  for (const wine of wines) {
    const known = once.get(keyOf(wine));
    if (!known || fitRank(wine) < fitRank(known)) once.set(keyOf(wine), wine);
  }
  const rows = [...once.values()].map((wine) => compare(words, wine));
  const settled = settle(rows);
  // By fit, then by the producer, then by how much of the label a wine explains, and only then by how little else is in its name.
  rows.sort((one, other) => Number(other === settled) - Number(one === settled) || fitRank(one.wine) - fitRank(other.wine)
    || Number(other.estate) - Number(one.estate) || other.explained - one.explained || other.share - one.share);
  const five = rows.slice(0, LABEL_MATCHES_MAX);
  // Two of them always have a place. First the best one that the words name whole: a grape that the label prints explains more of
  // the longer names it stands in, and a big estate has many of those.
  const plainest = rows.find((row) => row.complete);
  if (plainest && !five.includes(plainest)) five.splice(-1, 1, plainest);
  // An estate can be called like a word in the name of another's wine, and its wines could take all five places. So a wine that
  // explains as much of the label as any, and whose estate isn't among those, takes the place of one that explains less.
  const most = Math.max(0, ...rows.map((row) => row.explained));
  const shown = five.filter((row) => row.explained === most).map(({ wine }) => spelled(wine.producer));
  const missed = rows.find((row) => row.explained === most && !shown.includes(spelled(row.wine.producer)));
  const least = five.findLastIndex((row) => row.explained < most && row !== plainest);
  if (missed && least >= 0) five.splice(least, 1, missed);
  // The surest of them stands first.
  return five
    .map((row) => ({ wine: row.wine, confidence: CONFIDENCE_ORDER[row === settled ? 0 : row.share >= 0.5 ? 1 : 2], vintage: row.vintage }))
    .sort((one, other) => CONFIDENCE_ORDER.indexOf(one.confidence) - CONFIDENCE_ORDER.indexOf(other.confidence));
}
