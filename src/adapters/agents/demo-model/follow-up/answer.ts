import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import { clearAmount, isYear, unitOf, type SaidAmount } from "./amounts";
import { foldWords, holdsPhrase, type Option } from "./options";

/** What a short answer says about which wine it means. Each part is held against its own part of a listed wine. */
export type Answer = {
  /** A listed line sent back whole. */
  label?: string;
  /** Words of a name, or a name and its number: ["nebbiolo"], ["cuvee", "2"]. */
  phrases: string[][];
  /** Said as a place, so never held against a name: ["bin", "a"]. */
  places: string[][];
  /** A place word on its own, which a wine's name may hold too: "cellar". */
  spots: string[];
  /** "2019", "nv" or "unknown". */
  vintages: string[];
  codes: string[];
  volumeMl?: number;
  kind?: ReceivingPackageKind;
  sourceRef?: string;
  yes: boolean;
  no: boolean;
  /** Holds a number that could be an amount or part of a label. */
  unclear: boolean;
  /** Holds words the last reply did not show, so only the records can say whether it is an answer. */
  tentative: boolean;
};

type Reading = {
  about: "count" | "receive";
  options: readonly Option[];
  /** The amount so far: saying it again changes nothing. */
  quantity: number;
  /** What is left in a bottle was counted, in ml. */
  inMl: boolean;
  /** Words no listed wine holds are let through, for the records to decide. */
  openWords: boolean;
};

/** Words that carry an answer along but name nothing: "the 2019 one, please". */
const FILLER = new Set([
  "all", "an", "and", "actually", "are", "arrived", "at", "bottle", "bottles", "btl", "btls", "but", "by", "came", "code", "counted", "delivery", "ending", "for",
  "from", "in", "is", "it", "its", "just", "mean", "meant", "my", "no", "of", "oh", "on", "one", "ones", "only", "open", "our", "please", "sealed", "size", "sorry",
  "thanks", "that", "the", "these", "think", "this", "those", "to", "us", "vintage", "was", "we", "were", "with", "wine", "year",
]);
const YES = new Set(["yes", "yeah", "yep", "ok", "okay", "correct", "right", "exactly", "sure"]);
const PLACE_NOUN = new Set([
  "aisle", "bar", "bay", "bin", "cabinet", "cellar", "column", "cooler", "counter", "display", "floor", "fridge", "kitchen", "level", "office", "rack", "room", "row",
  "section", "shelf", "storage", "store", "zone",
]);
const ARTICLES = new Set(["the", "our", "my"]);
/** Left over from "it's", "d'Alba" and the like when no listed name holds them. */
const STRAY_LETTERS = new Set(["a", "d", "i", "l", "m", "s"]);

/** A message that opens like this, or ends with a question mark, asks something of its own. */
const ASKS = /\?\s*$|^\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually)[\s,]+)*(?:is|are|was|were|am|does|do|did|has|have|can|could|should|would|will|may|what|whats|which|when|where|who|why|how|any)\b/i;
/** "Open bottle 1a2b3c" is one of our own option lines; "open the 2019" is something to do. */
const OPENS_ONE = /^\s*open\b(?!\s+(?:one|bottle)\b)/i;
const REF = /\b(?:ref(?:erence)?|invoice|inv|purchase\s+order|po)\b\s*(?:(?:number|no|is|was)\b\.?\s*|[:#]\s*)*([a-z0-9._/-]*\d[a-z0-9._/-]*)/i;
const REFUSES = /^\s*(?:no|nope|wrong|not\s+(?:that|this)(?:\s+one)?)\b[\s,.]*/i;
const COUNTED = /^\s*(?:(?:no|sorry|actually|ok|okay)[\s,]+)*(?:(?:i|we)\s+)?(?:have\s+)?(counted|received?|got)\s+(\d+(?:\.\d+)?)\s*(?:(?:sealed\s+)?(bottles?|btls?|cases?|cans?|kegs?|packages?|ml)\b)?\s*(?:of\b)?(.*)$/i;

const blank = (): Answer => ({ phrases: [], places: [], spots: [], vintages: [], codes: [], yes: false, no: false, unclear: false, tentative: false });

/** Whether an answer says anything about which wine it means. */
export function identifies(answer: Answer): boolean {
  return answer.label !== undefined || answer.volumeMl !== undefined || answer.kind !== undefined
    || [answer.phrases, answer.places, answer.spots, answer.vintages, answer.codes].some((said) => said.length > 0);
}

/** Whether it names a wine, not just a vintage, size, place or code. */
export const namesWine = (answer: Answer) => answer.phrases.some((phrase) => phrase.some((word) => /\p{L}/u.test(word)));

/** The name words it gives, once each. */
export const phraseWords = (answer: Answer) => [...new Set(answer.phrases.flat())].join(" ");

function takeSize(text: string): { volumeMl?: number; rest: string } {
  const found = /\b(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|cl|l|lit(?:er|re)s?)\b/i.exec(text);
  if (found) {
    const unit = found[2].toLowerCase();
    const volumeMl = Math.round(Number(found[1]) * (unit.startsWith("m") ? 1 : unit === "cl" ? 10 : 1000));
    return volumeMl > 0 && volumeMl <= 100_000 ? { volumeMl, rest: text.replace(found[0], " ") } : { rest: text };
  }
  return /\bmagnums?\b/i.test(text) ? { volumeMl: 1500, rest: text.replace(/\bmagnums?\b/i, " ") } : { rest: text };
}

function takeKind(text: string, options: readonly Option[]): { kind?: ReceivingPackageKind; rest: string } {
  const found = /\b(cans?|kegs?|bag[\s-]*in[\s-]*box(?:es)?)\b/i.exec(text);
  if (found) {
    const said = found[1].toLowerCase();
    return { kind: said.startsWith("can") ? "can" : said.startsWith("keg") ? "keg" : "bag_in_box", rest: text.replace(found[0], " ") };
  }
  // "The bottle" says something only beside a can or a keg.
  const mixed = options.some((option) => option.kind !== "bottle") && options.some((option) => option.kind === "bottle");
  return mixed && /\bbottles?\b/i.test(text) ? { kind: "bottle", rest: text } : { rest: text };
}

/** Sorts the words into the parts of a label. Null when one of them is no part of any. */
function readWords(tokens: readonly string[], answer: Answer, { about, options, quantity, openWords }: Reading): Answer | null {
  const inNames = (phrase: string[]) => options.some((option) => holdsPhrase(option.name, phrase));
  const inPlaces = (phrase: string[]) => options.some((option) => holdsPhrase(option.place, phrase));
  const isPlaceNumber = (word: string | undefined): word is string => word !== undefined && (/^(?:\d{1,3}|[a-z])$/.test(word) || (/\d/.test(word) && inPlaces([word])));
  const alone = tokens.filter((word) => !FILLER.has(word)).length === 1;
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i], before = tokens[i - 1], after = tokens[i + 1];
    if (about === "count" && (word === "in" || word === "at")) {
      let next = i + 1;
      while (ARTICLES.has(tokens[next])) next += 1;
      const start = next;
      for (; next < tokens.length; next += 1) {
        const part = tokens[next];
        if (PLACE_NOUN.has(part)) answer.places.push([part]);
        else if (isPlaceNumber(part) || inPlaces([part])) {
          if (next > start) answer.places.at(-1)!.push(part); else answer.places.push([part]);
        } else break;
      }
      if (next > start) { i = next - 1; continue; }
    }
    if (about === "count" && PLACE_NOUN.has(word)) {
      // "Bin 389" can be a wine: it is one when a name holds it and no place does.
      if (after !== undefined && inNames([word, after]) && !inPlaces([word, after])) { answer.phrases.push([word, after]); i += 1; }
      else if (isPlaceNumber(after)) { answer.places.push([word, after]); i += 1; }
      else if (before !== undefined && inPlaces([before, word])) answer.places.push([before, word]);
      else answer.spots.push(word);
      continue;
    }
    if (about === "count" && (options.some((option) => option.code === word) || (/^[0-9a-f]{6}$/.test(word) && /\d/.test(word)))) { answer.codes.push(word); continue; }
    if (isYear(word) || word === "nv") { answer.vintages.push(word); continue; }
    if (word === "unknown" && options.some((option) => option.vintageUnknown)) { answer.vintages.push(word); continue; }
    const pair = before === undefined ? null : [before, word];
    if (/^\p{N}+$/u.test(word)) {
      if (pair && inNames(pair)) answer.phrases.push(pair);
      else if (pair && inPlaces(pair)) answer.places.push(pair);
      else if (after !== undefined && inNames([word, after])) answer.phrases.push([word, after]);
      else if (options.some((option) => option.volumeMl === Number(word))) answer.volumeMl = Number(word);
      else if (openWords && before !== undefined && !FILLER.has(before)) { answer.phrases.push([before, word]); answer.tentative = true; }
      else if (openWords && after !== undefined && !FILLER.has(after)) { answer.phrases.push([word, after]); answer.tentative = true; }
      else if (!(Number(word) === quantity && /^(?:bottles?|btls?)$/.test(after ?? ""))) answer.unclear = true;
      continue;
    }
    if (/^[a-z]$/.test(word)) {
      if (pair && (inNames(pair) || inPlaces(pair))) answer[inNames(pair) ? "phrases" : "places"].push(pair);
      else if (alone && (inNames([word]) || inPlaces([word]))) answer[inNames([word]) ? "phrases" : "places"].push([word]);
      else if (openWords && before !== undefined && !FILLER.has(before)) answer.phrases.push([before, word]);
      else if (!STRAY_LETTERS.has(word)) return null;
      continue;
    }
    if (YES.has(word)) { answer.yes = true; continue; }
    if (FILLER.has(word)) continue;
    const begins = word.length > 2 && options.some((option) => [...option.name, ...option.place].some((held) => held.startsWith(word)));
    if (!begins && !inNames([word]) && !inPlaces([word])) {
      if (!openWords) return null;
      answer.tentative = true;
    }
    answer.phrases.push([word]);
  }
  if (/\b(?:that|this) one\b/.test(tokens.join(" ")) && !identifies(answer)) answer.yes = true;
  return answer;
}

function readRest(text: string, reading: Reading): Answer | null {
  const answer = blank();
  let rest = text.replace(/\bnon[\s-]*vintage\b/gi, " NV ");
  if (REFUSES.test(rest)) { answer.no = true; rest = rest.replace(REFUSES, ""); }
  if (reading.about === "receive") {
    const ref = REF.exec(rest);
    if (ref) { answer.sourceRef = ref[1].slice(0, 64); rest = rest.replace(ref[0], " "); }
  }
  const size = takeSize(rest);
  const kind = takeKind(size.rest, reading.options);
  if (size.volumeMl !== undefined) answer.volumeMl = size.volumeMl;
  if (kind.kind) answer.kind = kind.kind;
  if (/\d\.\d/.test(kind.rest)) answer.unclear = true;
  return readWords(foldWords(kind.rest.replace(/\d+\.\d+/g, " ")), answer, reading);
}

export type ReadAnswer = { answer: Answer; amount?: SaidAmount };

/**
 * Reads a message as an answer to the last reply, or says it isn't one (null).
 * Every word has to be part of a listed wine, a clear vintage, size, place or
 * code, or a word that carries nothing.
 */
export function readAnswer(text: string, reading: Reading): ReadAnswer | null {
  const line = text.trim().replace(/^-\s*/, "");
  if (reading.options.some((option) => option.label === line)) return { answer: { ...blank(), label: line } };
  if (ASKS.test(text) || OPENS_ONE.test(text)) return null;

  const again = COUNTED.exec(text);
  if (again) {
    // "I counted 4 of the 2019" leans on the wine already named. With a wine of its own it is a new request.
    const [, verb, value, unit, rest] = again;
    if ((verb.toLowerCase() === "counted") !== (reading.about === "count")) return null;
    const year = isYear(value) && !unit;
    if (!year && reading.about === "count" && (unitOf(unit) === "ml") !== reading.inMl) return null;
    const answer = readRest(year ? `${value} ${rest}` : rest, { ...reading, openWords: false });
    return !answer || namesWine(answer) ? null : withAmount(answer, year ? undefined : { value, unit: unitOf(unit) }, reading);
  }
  const { amount, rest, unclear } = clearAmount(text, reading.options);
  // "375 ml" is a size, listed or not, unless ml is what was counted.
  const sized = amount?.unit === "ml" && !reading.inMl;
  const answer = readRest(sized ? text : rest, reading);
  if (!answer) return null;
  if (unclear) answer.unclear = true;
  if (/^\s*(?:no|nope)\b/i.test(text)) answer.no = true;
  if (/^\s*(?:yes|yeah|yep)\b/i.test(text)) answer.yes = true;
  const said = sized ? undefined : amount;
  if (!said && !identifies(answer) && !answer.yes && !answer.unclear && answer.sourceRef === undefined) return null;
  return withAmount(answer, said, reading);
}

/** An amount in a unit the request can't take is not used: the person is asked again. */
function withAmount(answer: Answer, amount: SaidAmount | undefined, { about, inMl }: Reading): ReadAnswer {
  if (!amount) return { answer };
  if (about === "receive") {
    if (amount.unit !== null && amount.unit !== "case" && amount.unit !== "ml" && amount.unit !== "bottle") return { answer: { ...answer, kind: amount.unit }, amount };
    return { answer, amount };
  }
  const taken = inMl ? amount.unit === "ml" : amount.unit === null || amount.unit === "bottle";
  return taken ? { answer, amount } : { answer: { ...answer, unclear: true } };
}
