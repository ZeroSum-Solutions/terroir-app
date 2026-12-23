import { asTyped, firmKind, isOneLetterSlip, plainText, type NameTarget } from "./name-match";
import type { FactField } from "./pairing-guide";
import { RefusalReader, type Verdict } from "./refusal";
import { isFiller, knownWords, vocabulary, type Meaning, type Phrase } from "./vocabulary";

type Base = { /** The words as typed, for showing back. */ said: string[]; ruledOut: boolean };
export type FactTerm = Base & { kind: "fact"; field: FactField; values: string[] };
export type GrapeTerm = Base & { kind: "grape"; grapes: string[]; /** Some of it may just as well be a word on a label. */ part: boolean };
export type DishTerm = Base & { kind: "dish"; groups: string[]; ruledOut: false };
export type NameTerm = Base & { kind: "name"; target: NameTarget };
export type Term = FactTerm | GrapeTerm | DishTerm | NameTerm;
export type ParsedQuery = {
  /** Every word that is not filler or a size, however it was typed, for matching a whole label. */ words: string[]; terms: Term[];
  /** Things said that nothing recorded can answer. */ ignored: string[];
  /** Things named near a refusal that may be wanted or refused. They are not used either way. */ unclear: string[];
  /** Small words that were passed over. */ skipped: string[];
};

const SIZE_WORDS: Readonly<Record<string, number>> = { magnum: 1500, magnums: 1500 };
/** A unit must end there: "2018 L'Ermitage" is a vintage and a name, not litres. */
const SIZES = /(\d+(?:[.,]\d+)?)\s*(ml|cl|l|lt|litres?|liters?)\b(?!['’])/gi;
/** The sizes a wine in stock can have, in ml. */
const SMALLEST = 50, LARGEST = 30_000;
const sizeToken = (all: string, amount: string, unit: string) => {
  const scale = unit.toLowerCase() === "ml" ? 1 : unit.toLowerCase() === "cl" ? 10 : 1000;
  const ml = Math.round(Number(amount.replace(",", ".")) * scale);
  return ml >= SMALLEST && ml <= LARGEST ? ` size${ml} ` : all;
};
const sizeOf = (word: string) => /^size(\d+)$/.exec(word)?.[1] ?? null;
const shown = (word: string) => { const size = sizeOf(word); return size === null ? word : `${size} ml`; };
const IS = new Set(["is", "are", "was"]);
const REFUSES_WHAT_CAME_BEFORE = new Set(["isnt", "arent", "wasnt"]);
const NO_LONGER_OFFERED = new Set(["out", "off"]);
/** Bottle sizes people type without "ml". */
const BARE_SIZES = new Set(["187", "200", "250", "375", "500", "620", "720", "750"]);
/** "No 7" on a label is a number. "No 2020" and "no 750" refuse a vintage and a size. */
const isLabelNumber = (word: string) => /^\d{1,3}$/.test(word) && !BARE_SIZES.has(word);
const DONENESS_MEATS = new Set(["Beef", "Lamb", "Veal", "Pork", "Game Meat", "Barbecue"]);
const NOT_LATIN = /[^\p{Script=Latin}\P{L}]/u;

/** Signs that stand for a word. Dropped, "no reds/whites" would refuse only the reds. */
const spellOut = (query: string) => query.replace(/(^|\s)w\/o(?=\s|$)/gi, "$1without").replace(/(^|\s)w\/(?=\s|\p{L})/giu, "$1with ")
  .replace(/[&+]/g, " and ").replace(/(\p{L}|\d{2})\s*[/|]\s*(?=\p{L}|\d{2})/gu, "$1 or ");

type Words = { words: string[]; /** Words that follow a comma or a semicolon. */ breaks: Set<number>; literal: Set<number>; /** Words typed with an apostrophe-s: a name, not a plural. */ possessive: Set<number> };
/** The request in plain words. */
function readWords(query: string): Words {
  const words: string[] = [], breaks = new Set<number>(), literal = new Set<number>(), possessive = new Set<number>();
  // A comma between two digits is a decimal comma and was read as a size above.
  for (const token of spellOut(query).replace(SIZES, sizeToken).replace(/(^|\s)un-(?=\p{L})/giu, "$1not ").replace(/[,;:]/g, " , ").split(/\s+/).filter(Boolean)) {
    if (token === ",") { breaks.add(words.length); continue; }
    // Greek, Japanese and the like would normalise to nothing. Kept as typed, they are still searched for.
    if (NOT_LATIN.test(token)) { const typed = asTyped(token).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""); if (typed) { literal.add(words.length); words.push(typed); } continue; }
    words.push(...plainText(token).split(" ").filter(Boolean));
    if (/\p{L}['’](?:s|S)?[^\p{L}\p{N}]*$/u.test(token)) possessive.add(words.length - 1);
  }
  return { words, breaks, literal, possessive };
}

const startsAt = (words: readonly string[], at: number, phrase: readonly string[]) => phrase.every((part, i) => words[at + i] === part);
/** The same word, singular or plural. A body or sweetness word has no plural, so "Richs" is a name. */
const sameWord = (typed: string, known: string, { meaning }: Phrase) => typed === known
  || (meaning.kind !== "fact" || meaning.field === "style" || known === "wine") && typed.length > 3 && (typed === `${known}s` || known === `${typed}s`);

function addTerm(terms: Term[], meaning: Exclude<Meaning, { kind: "cooking" }>, said: string[], ruledOut: boolean) {
  // Two styles asked for together mean either one, and so do two grapes.
  for (const term of terms) {
    if (term.ruledOut !== ruledOut || term.kind !== meaning.kind) continue;
    if (term.kind === "fact" && meaning.kind === "fact" && term.field === meaning.field) { term.values.push(...meaning.values); term.said.push(...said); return; }
    if (term.kind === "grape" && meaning.kind === "grape") { term.grapes.push(...meaning.grapes); term.said.push(...said); term.part ||= meaning.part ?? false; return; }
    if (term.kind === "dish" && meaning.kind === "dish" && term.groups.join() === meaning.groups.join()) return;
  }
  if (meaning.kind === "fact") terms.push({ kind: "fact", field: meaning.field, values: [...meaning.values], said, ruledOut });
  else if (meaning.kind === "grape") terms.push({ kind: "grape", grapes: [...meaning.grapes], part: meaning.part ?? false, said, ruledOut });
  else terms.push({ kind: "dish", groups: [...meaning.groups], said, ruledOut: false });
}

/**
 * Splits a request into what it asks for and what it refuses. Whole words only: "red" is never found
 * inside "Fred". `isOnALabel` says whether a word starts a word on some label in stock. `plain` are more small words.
 */
export function parseQuery(query: string, recordedGrapes: ReadonlySet<string>, isOnALabel: (word: string) => boolean, plain: ReadonlySet<string> = new Set()): ParsedQuery {
  const isSmall = (word: string) => isFiller(word) || plain.has(word);
  const { words, breaks, literal, possessive } = readWords(query);
  const known = vocabulary(recordedGrapes);
  const refusal = new RefusalReader(words, breaks);
  const terms: Term[] = [], ignored: string[] = [], unclear: string[] = [], skipped: string[] = [];
  const sizes = new Set<number>(); // where a size was typed: it is never part of a label
  type Asked = { said: string[]; end: number; undo: () => void };
  let last = null as Asked | null; // the last thing asked for, in case a "no thanks" follows it
  let joined = null as Asked | null; // what "and" or "or" adds the next thing to

  const phraseAt = (at: number): Phrase | undefined => known.find(p => p.words.every((part, i) =>
    at + i < words.length && (possessive.has(at + i) ? words[at + i] === part : sameWord(words[at + i], part, p)) && (i === 0 || !breaks.has(at + i))));
  const add = (at: number, phrase: Phrase) => {
    const said = words.slice(at, at + phrase.words.length).join(" ");
    const { meaning } = phrase;
    if (meaning.kind === "cooking") { ignored.push(said); return; }
    const verdict = refusal.verdict(at, meaning.kind === "fact" ? meaning.field : meaning.kind);
    if (verdict === "unclear") { unclear.push(said); last = joined = null; return; }
    if (verdict === "refused" && meaning.kind === "dish") { ignored.push(`not ${said}`); last = joined = null; return; }
    const before = structuredClone(terms);
    addTerm(terms, meaning, [said], verdict === "refused");
    last = verdict === "wanted" ? { said: [...joined?.said ?? [], said], end: at + phrase.words.length, undo: joined?.undo ?? (() => { terms.splice(0, terms.length, ...before); }) } : null;
    joined = null;
  };
  const addName = (at: number, length: number, target: NameTarget, verdict: Verdict = refusal.verdict(at, "name")) => {
    const said = words.slice(at, at + length).map(shown).join(" ");
    if (verdict === "unclear") unclear.push(said);
    else terms.push({ kind: "name", target, said: [said], ruledOut: verdict === "refused" });
    last = joined = null;
  };

  /** "Sweet is not ok" refuses what came before it. That can't be told for sure, so the thing named counts neither way. */
  const doubtLast = () => { if (last) { last.undo(); unclear.push(...last.said); last = joined = null; } };
  /** Whether the refusal at `at` speaks about the thing just named: "sweet isn't", "sweet is not". */
  const isAboutLast = (at: number) => last !== null
    && (last.end === at && REFUSES_WHAT_CAME_BEFORE.has(words[at]) || last.end === at - 1 && IS.has(words[at - 1]) && words[at] === "not");
  /** "Medium" right after a meat is how it is cooked. After a comma it may be the wine or the meat. */
  const isDoneness = (at: number, phrase: Phrase) => phrase.words.join(" ") === "medium" && last?.end === at && (!breaks.has(at) || at === words.length - 1)
    && terms.some(t => t.kind === "dish" && t.said.at(-1) === last?.said.at(-1) && t.groups.some(group => DONENESS_MEATS.has(group)));
  let aboutLast = false;

  for (let at = 0; at < words.length;) {
    const word = words[at];
    refusal.comma(at);
    if (literal.has(at)) { addName(at, 1, { literal: word }); at += 1; continue; }
    const size = sizeOf(word) ?? SIZE_WORDS[word];
    if (size !== undefined) { sizes.add(at); addName(at, 1, { volumeMl: Number(size) }); at += 1; continue; }
    if (startsAt(words, at, ["half", "bottle"])) { sizes.add(at).add(at + 1); addName(at, 2, { volumeMl: 375 }); at += 2; continue; }
    if (startsAt(words, at, ["non", "vintage"])) { addName(at, 2, { nonVintage: true }); at += 2; continue; }
    if (word === "nv") { addName(at, 1, { nonVintage: true }); at += 1; continue; }
    if (word === "no" && isLabelNumber(words[at + 1] ?? "")) { at += 1; continue; }
    // "Sweet wines are out" and "sweet is off the menu" say no to what came before.
    if (NO_LONGER_OFFERED.has(word) && last?.end === at - 1 && IS.has(words[at - 1])) { doubtLast(); at += 1; continue; }
    const steered = refusal.step(at);
    if (steered) { aboutLast ||= isAboutLast(at); at += steered; continue; }
    const phrase = phraseAt(at);
    if (phrase && isDoneness(at, phrase)) { (breaks.has(at) ? unclear : ignored).push(word); at += 1; continue; }
    if (phrase) { aboutLast = false; add(at, phrase); at += phrase.words.length; continue; }
    if (isSmall(word)) {
      skipped.push(word);
      if ((word === "and" || word === "or") && last?.end === at) joined = last;
      else if ((word === "wine" || word === "wines") && last?.end === at) last.end += 1;
      refusal.filler(at); at += 1; continue;
    }
    if (isOnALabel(word) || firmKind({ word })) addName(at, 1, { word });
    else { if (aboutLast) doubtLast(); addName(at, 1, { word }, refusal.unknownWord(at)); }
    aboutLast = false;
    at += 1;
  }
  if (refusal.hanging) doubtLast();
  const content = words.filter((word, at) => !isSmall(word) && !sizes.has(at));
  // Nothing but small words: they can still be the start of a name.
  if (!terms.length && !ignored.length && !unclear.length) for (const word of words) terms.push({ kind: "name", target: { word }, said: [word], ruledOut: false });
  return { words: content.length ? content : words, terms: withoutCookingMethod(terms), ignored, unclear, skipped };
}

/** A dish, grape or style one letter away from a word nothing answered. Only ever shown, never searched for. */
export function spellingHint(word: string): string | null {
  return word.length >= 5 && /^[a-z]+$/.test(word) ? knownWords().find(known => isOneLetterSlip(word, known)) ?? null : null;
}

/** "Grilled salmon" is about the salmon. The grill only counts when it is all we know. */
function withoutCookingMethod(terms: Term[]): Term[] {
  const isMethod = (t: Term) => t.kind === "dish" && t.said.every(word => word.startsWith("grill"));
  return terms.some(t => t.kind === "dish" && !isMethod(t)) ? terms.filter(t => !isMethod(t)) : terms;
}
