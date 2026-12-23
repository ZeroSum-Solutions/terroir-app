import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import { isYear } from "./amounts";
import { blank, identifies, type Answer, type Reading } from "./answer";
import { foldWords, holdsPhrase, type Option } from "./options";

/** Words that carry an answer along but name nothing: "the 2019 one, please". */
const FILLER = new Set([
  "all", "an", "and", "actually", "are", "arrived", "at", "believe", "bottle", "bottles", "btl", "btls", "but", "by", "came", "code", "counted", "delivery", "ending", "for",
  "from", "guess", "in", "is", "it", "its", "just", "mean", "meant", "my", "no", "of", "oh", "on", "one", "ones", "only", "our", "please", "say", "size", "sorry",
  "thanks", "that", "the", "these", "think", "this", "those", "to", "us", "vintage", "was", "we", "were", "with", "wine", "year",
]);
/** Say whether a bottle has been opened, so they can disagree with what is counted. */
const OPENED = new Set(["open", "opened"]);
const SEALED = new Set(["sealed", "unopened", "closed"]);
const carriesNothing = (word: string) => FILLER.has(word) || OPENED.has(word) || SEALED.has(word);
const YES = new Set(["yes", "yeah", "yep", "ok", "okay", "correct", "right", "exactly", "sure"]);
const PLACE_NOUN = new Set([
  "aisle", "bar", "bay", "bin", "cabinet", "cellar", "column", "cooler", "counter", "display", "floor", "fridge", "kitchen", "level", "office", "rack", "room", "row",
  "section", "shelf", "storage", "store", "zone",
]);
const ARTICLES = new Set(["the", "our", "my", "a", "an"]);
/** "In total" and "at hand" name no place. */
const NO_PLACE = new Set(["all", "total", "stock", "hand", "here", "there"]);
const TO_A_PLACE = /\b(?:in|into|to|at|on|onto)(?: (?:the|our|my|a|an))?$/;

/** "Bin 389" said as what was counted, when no listed place has that name: a wine. */
export function namesBin(text: string, options: readonly Option[]): boolean {
  const words = foldWords(text).filter((word) => !ARTICLES.has(word));
  return PLACE_NOUN.has(words[0]) && /^\d+$/.test(words[1] ?? "") && !options.some((option) => holdsPhrase(option.place, words.slice(0, 2)));
}

/** A bottle size said as a measure, "750 ml" or "1.5 l", and the text without it. */
export function takeMeasured(text: string): { volumeMl?: number; rest: string } {
  const found = /\b(\d+(?:\.\d+)?)\s*(ml|millilit(?:er|re)s?|cl|l|lit(?:er|re)s?)\b/i.exec(text);
  if (!found) return { rest: text };
  const unit = found[2].toLowerCase();
  const volumeMl = Math.round(Number(found[1]) * (unit.startsWith("m") ? 1 : unit === "cl" ? 10 : 1000));
  return volumeMl > 0 && volumeMl <= 100_000 ? { volumeMl, rest: text.replace(found[0], " ") } : { rest: text };
}

/** The same, with "magnum" as a size too. */
export function takeSize(text: string): { volumeMl?: number; rest: string } {
  const measured = takeMeasured(text);
  if (measured.volumeMl !== undefined) return measured;
  return /\bmagnums?\b/i.test(text) ? { volumeMl: 1500, rest: text.replace(/\bmagnums?\b/i, " ") } : { rest: text };
}

function takeKind(text: string, { options, inMl }: Reading): { kind?: ReceivingPackageKind; rest: string } {
  const found = /\b(cans?|kegs?|bag[\s-]*in[\s-]*box(?:es)?)\b/i.exec(text);
  if (found) {
    const said = found[1].toLowerCase();
    return { kind: said.startsWith("can") ? "can" : said.startsWith("keg") ? "keg" : "bag_in_box", rest: text.replace(found[0], " ") };
  }
  // "The bottle" says something only where a can or a keg could be meant. What is poured from is called a bottle, whatever it is.
  const other = options.some((option) => option.kind !== "bottle") && (!inMl || options.some((option) => option.kind === "bottle"));
  return other && /\bbottles?\b/i.test(text) ? { kind: "bottle", rest: text } : { rest: text };
}

/** Sorts the words into the parts of a label. Null when one of them is no part of any. */
function readWords(tokens: readonly string[], answer: Answer, { about, options, quantity, inMl, openWords }: Reading): Answer | null {
  const inNames = (phrase: string[]) => options.some((option) => holdsPhrase(option.name, phrase));
  const inPlaces = (phrase: string[]) => options.some((option) => holdsPhrase(option.place, phrase));
  const isPlaceNumber = (word: string | undefined): word is string => word !== undefined && (/^(?:\d{1,3}|[a-z])$/.test(word) || (/\d/.test(word) && inPlaces([word])));
  const alone = tokens.filter((word) => !carriesNothing(word)).length === 1;
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i], before = tokens[i - 1], after = tokens[i + 1];
    if (about === "count" && (word === "in" || word === "at") && !(after !== undefined && inNames([word, after]))) {
      // Every word after "in" is the place that was said. One that names no place must not find a producer instead.
      let next = i + 1;
      while (ARTICLES.has(tokens[next])) next += 1;
      const start = next;
      for (; next < tokens.length; next += 1) {
        const part = tokens[next];
        if (isYear(part) || carriesNothing(part) || NO_PLACE.has(part)) break;
        if (next > start && (isPlaceNumber(part) || (!PLACE_NOUN.has(part) && inPlaces([tokens[next - 1], part])))) answer.places.at(-1)!.push(part);
        else answer.places.push([part]);
      }
      if (next > start) { i = next - 1; continue; }
    }
    // "The 2019 in the bar": a delivery holds no place, and "bar" must not find a Barolo instead.
    if (about === "receive" && PLACE_NOUN.has(word) && !inNames([word]) && TO_A_PLACE.test(tokens.slice(0, i).join(" "))) { answer.problem = "again"; continue; }
    if (about === "count" && NO_PLACE.has(word) && (before === "in" || before === "at")) continue;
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
    if (/^\d{4}s$/.test(word) && isYear(word.slice(0, 4))) { answer.vintages.push(word.slice(0, 4)); continue; }
    if (word === "unknown" && options.some((option) => option.vintageUnknown)) { answer.vintages.push(word); continue; }
    const pair = before === undefined ? null : [before, word];
    if (/^\p{N}+$/u.test(word)) {
      if (pair && inNames(pair)) answer.phrases.push(pair);
      else if (pair && inPlaces(pair)) answer.places.push(pair);
      else if (after !== undefined && inNames([word, after])) answer.phrases.push([word, after]);
      else if (options.some((option) => option.volumeMl === Number(word))) answer.volumeMl = Number(word);
      else if (openWords && before !== undefined && !carriesNothing(before)) { answer.phrases.push([before, word]); answer.tentative = true; }
      else if (openWords && after !== undefined && !carriesNothing(after)) { answer.phrases.push([word, after]); answer.tentative = true; }
      else if (!(Number(word) === quantity && /^(?:bottles?|btls?)$/.test(after ?? ""))) answer.problem = "unclear";
      continue;
    }
    if (/^[a-z]$/.test(word)) {
      if (pair && (inNames(pair) || inPlaces(pair))) answer[inNames(pair) ? "phrases" : "places"].push(pair);
      else if (alone && (inNames([word]) || inPlaces([word]))) answer[inNames([word]) ? "phrases" : "places"].push([word]);
      // "Producer A" with only a Producer B listed: the letter is part of the name, so nothing fits.
      else if (before !== undefined && !carriesNothing(before) && !YES.has(before) && !/\d/.test(before)) answer.phrases.push([before, word]);
      else if (!((word === "a" || word === "i") && after !== undefined)) return null;
      continue;
    }
    const isName = inNames([word]) || inPlaces([word]);
    if (OPENED.has(word) && !isName) {
      if (about === "receive") return null;
      if (!inMl) answer.problem = "sealed";
      continue;
    }
    if (SEALED.has(word) && !isName) { if (about === "count" && inMl) answer.problem = "ml"; continue; }
    if (YES.has(word)) { answer.yes = true; continue; }
    if (FILLER.has(word)) continue;
    const begins = word.length > 2 && options.some((option) => [...option.name, ...option.place].some((held) => held.startsWith(word)));
    if (!begins && !isName) {
      if (!openWords) return null;
      answer.tentative = true;
    }
    answer.phrases.push([word]);
  }
  if (/\b(?:that|this) one\b/.test(tokens.join(" ")) && !identifies(answer)) answer.yes = true;
  return answer;
}

/** Takes off what an apostrophe leaves behind: "it's", "I'd", "Alpha's", "d'Alba". */
const withoutApostrophes = (text: string) => text.replace(/\bI['’](?:d|m|ve|ll)\b/gi, " ").replace(/['’]s\b/gi, " ").replace(/\b[a-z]['’](?=\p{L})/giu, " ");

function readPart(text: string, reading: Reading): Answer | null {
  const answer = blank();
  const rest = text.replace(/\bnon[\s-]*vintage\b/gi, " NV ");
  // "Magnum Red" may be a listed name, and then it is held against the names and the sizes both. "Magnums" is only ever a size.
  const size = !/\bmagnums\b/i.test(rest) && reading.options.some((option) => option.name.includes("magnum")) ? takeMeasured(rest) : takeSize(rest);
  const kind = takeKind(size.rest, reading);
  // While ml is counted, "750 ml" may be the bottle's size or what is left in it.
  if (size.volumeMl !== undefined && reading.inMl) answer.problem = "unclear";
  else if (size.volumeMl !== undefined) answer.volumeMl = size.volumeMl;
  if (kind.kind) answer.kind = kind.kind;
  if (/\d\.\d/.test(kind.rest)) answer.problem = "unclear";
  return readWords(foldWords(withoutApostrophes(kind.rest).replace(/\d+\.\d+/g, " ")), answer, reading);
}

const NOT = /\b(?:(?:all|any|anything|everything|either)(?:\s+(?:one|wine|bottle)s?)?\s+(?:but|except(?:\s+for)?)|but\s+not|not|wrong|except(?:\s+for)?|other\s+than)\b/i;
const NEXT_CLAUSE = /[,;]|\.\s|\bbut\b|\bit(?:\s+was|['’]s)\b/i;
const POINTS = /^\s*(?:(?:that|this|it)(?:['’]?s|\s+is|\s+was)?|the)?(?:\s*(?:one|wine|bottle))?[\s.!]*$/i;

/** Reads the words of an answer. What comes after "not", "wrong" or "all but" is left out, never picked. */
export function readRest(text: string, reading: Reading): Answer | null {
  const found = NOT.exec(text);
  if (!found || reading.options.some((option) => foldWords(found[0]).every((word) => option.name.includes(word)))) return readPart(text, reading);
  const before = text.slice(0, found.index), after = text.slice(found.index + found[0].length);
  const next = NEXT_CLAUSE.exec(after);
  const trailing = /[\p{L}\p{N}]/u.test(after) === false;
  const [not, rest] = trailing ? [before, ""] : next ? [after.slice(0, next.index), `${before} ${after.slice(next.index)}`] : [after, before];
  const answer = readPart(rest, reading);
  if (!answer) return null;
  if (POINTS.test(not)) return { ...answer, rejects: true };
  const left = readPart(not, reading);
  if (!left || (left.problem === undefined && !identifies(left))) return null;
  return left.problem ? { ...answer, problem: left.problem } : { ...answer, not: left };
}
