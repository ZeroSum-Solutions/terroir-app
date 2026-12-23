import { NEGATION_PHRASES, isNegated, normalize } from "@/lib/wine-intelligence/assistant-lexicon";
import { isOneLetterSlip, type NameTarget } from "./name-match";
import type { FactField } from "./pairing-guide";
import { forNegation, isFiller, vocabulary, type Meaning, type Phrase } from "./vocabulary";

type Base = { /** The words as typed, for showing back. */ said: string[]; ruledOut: boolean };
export type FactTerm = Base & { kind: "fact"; field: FactField; values: string[] };
export type GrapeTerm = Base & { kind: "grape"; grapes: string[] };
export type DishTerm = Base & { kind: "dish"; groups: string[]; ruledOut: false };
export type NameTerm = Base & { kind: "name"; target: NameTarget };
export type Term = FactTerm | GrapeTerm | DishTerm | NameTerm;
export type ParsedQuery = { /** Every word that is not filler, for matching a whole label. */ words: string[]; terms: Term[]; ignored: string[] };

const VOCABULARY_SLIP_LETTERS = 6;
const SIZE_WORDS: Readonly<Record<string, number>> = { magnum: 1500, magnums: 1500 };
const LITRES = /(\d+(?:[.,]\d+)?)\s*(ml|cl|l|lt|litres?|liters?)\b/gi;
const sizeToken = (_all: string, amount: string, unit: string) => {
  const scale = unit.toLowerCase() === "ml" ? 1 : unit.toLowerCase() === "cl" ? 10 : 1000;
  return ` size${Math.round(Number(amount.replace(",", ".")) * scale)} `;
};
const sizeOf = (word: string) => /^size(\d+)$/.exec(word)?.[1] ?? null;
const shown = (word: string) => { const size = sizeOf(word); return size === null ? word : `${size} ml`; };

const NEGATIONS = NEGATION_PHRASES.map(p => p.split(" "));
/** Two more ways to say no at a table: "less sweet", "non sweet". */
const ALSO_NEGATES = new Set(["less", "non"]);
const startsAt = (words: readonly string[], at: number, phrase: readonly string[]) => phrase.every((part, i) => words[at + i] === part);
function negationLength(words: readonly string[], at: number): number {
  if (ALSO_NEGATES.has(words[at])) return 1;
  return Math.max(0, ...NEGATIONS.filter(p => startsAt(words, at, p)).map(p => p.length));
}

/** The same word, singular or plural. */
const sameWord = (typed: string, known: string) => typed === known || typed.length > 3 && (typed === `${known}s` || known === `${typed}s`);
function phraseAt(words: readonly string[], at: number, known: readonly Phrase[]): Phrase | undefined {
  return known.find(p => p.words.every((part, i) => at + i < words.length && sameWord(words[at + i], part)));
}

function addTerm(terms: Term[], meaning: Meaning, said: string[], ruledOut: boolean) {
  // Two styles asked for together mean either one, and so do two grapes.
  for (const term of terms) {
    if (term.ruledOut !== ruledOut || term.kind !== meaning.kind) continue;
    if (term.kind === "fact" && meaning.kind === "fact" && term.field === meaning.field) { term.values.push(...meaning.values); term.said.push(...said); return; }
    if (term.kind === "grape" && meaning.kind === "grape") { term.grapes.push(...meaning.grapes); term.said.push(...said); return; }
    if (term.kind === "dish" && meaning.kind === "dish" && term.groups.join() === meaning.groups.join()) return;
  }
  if (meaning.kind === "fact") terms.push({ kind: "fact", field: meaning.field, values: [...meaning.values], said, ruledOut });
  else if (meaning.kind === "grape") terms.push({ kind: "grape", grapes: [...meaning.grapes], said, ruledOut });
  else terms.push({ kind: "dish", groups: [...meaning.groups], said, ruledOut: false });
}

/**
 * Splits a request into what it asks for. Whole words only: "red" is never found inside "Fred".
 * `isOnALabel` says whether a word starts a word on some label in stock; a word that does is never
 * "corrected" into a dish or a style.
 */
export function parseQuery(query: string, recordedGrapes: ReadonlySet<string>, isOnALabel: (word: string) => boolean): ParsedQuery {
  const words = normalize(query.replace(LITRES, sizeToken)).split(" ").filter(Boolean);
  const reach = forNegation(words);
  const known = vocabulary(recordedGrapes);
  const terms: Term[] = [];
  const ignored: string[] = [];
  let ruledOutUntil = -1; // where the last ruled-out term ended, so "not sweet or heavy" rules out both

  const isRuledOut = (at: number) => {
    // "No 7" on a label is a number, not a refusal.
    if (/^\d+$/.test(words[at]) && words[at - 1] === "no") return false;
    return isNegated(reach, at) || ALSO_NEGATES.has(words[at - 1])
      || ruledOutUntil === at - 1 && ruledOutUntil > 0 && (words[at - 1] === "or" || words[at - 1] === "nor");
  };
  const add = (at: number, length: number, meaning: Meaning) => {
    const said = words.slice(at, at + length);
    const ruledOut = isRuledOut(at);
    if (ruledOut) ruledOutUntil = at + length;
    if (ruledOut && meaning.kind === "dish") ignored.push(`not ${said.join(" ")}`);
    else addTerm(terms, meaning, [said.join(" ")], ruledOut);
  };
  const addName = (at: number, length: number, target: NameTarget) => {
    const ruledOut = isRuledOut(at);
    if (ruledOut) ruledOutUntil = at + length;
    terms.push({ kind: "name", target, said: [words.slice(at, at + length).map(shown).join(" ")], ruledOut });
  };

  for (let at = 0; at < words.length;) {
    const word = words[at];
    const size = sizeOf(word) ?? SIZE_WORDS[word];
    if (size !== undefined) { addName(at, 1, { volumeMl: Number(size) }); at += 1; continue; }
    if (startsAt(words, at, ["half", "bottle"])) { addName(at, 2, { volumeMl: 375 }); at += 2; continue; }
    if (startsAt(words, at, ["non", "vintage"])) { addName(at, 2, { nonVintage: true }); at += 2; continue; }
    if (word === "nv") { addName(at, 1, { nonVintage: true }); at += 1; continue; }
    const phrase = phraseAt(words, at, known);
    if (phrase) { add(at, phrase.words.length, phrase.meaning); at += phrase.words.length; continue; }
    const negation = negationLength(words, at);
    if (negation) { at += negation; continue; }
    if (isFiller(word)) { at += 1; continue; }
    const slip = word.length >= VOCABULARY_SLIP_LETTERS && !isOnALabel(word)
      ? known.find(p => p.words.length === 1 && p.words[0].length >= VOCABULARY_SLIP_LETTERS - 1 && isOneLetterSlip(word, p.words[0])) : undefined;
    if (slip) add(at, 1, slip.meaning); else addName(at, 1, { word });
    at += 1;
  }
  const content = words.filter(word => !isFiller(word));
  // Nothing but small words: they can still be the start of a name.
  if (!terms.length && !ignored.length) for (const word of words) terms.push({ kind: "name", target: { word }, said: [word], ruledOut: false });
  return { words: content.length ? content : words, terms: withoutCookingMethod(terms), ignored };
}

/** "Grilled salmon" is about the salmon. The grill only counts when it is all we know. */
function withoutCookingMethod(terms: Term[]): Term[] {
  const isMethod = (t: Term) => t.kind === "dish" && t.said.every(word => word.startsWith("grill"));
  return terms.some(t => t.kind === "dish" && !isMethod(t)) ? terms.filter(t => !isMethod(t)) : terms;
}
