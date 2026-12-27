import { COUNT_VERB } from "../parse-intent";
import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import type { Option } from "./options";

/** What a person counted in: a package kind, cases, ml, or null when they said none. */
export type SaidUnit = ReceivingPackageKind | "case" | "ml" | null;
export type SaidAmount = { value: string; unit: SaidUnit };

export const isYear = (text: string) => /^(?:1[89]|2[01])\d{2}$/.test(text);

const NUMBER = "(-?\\d+(?:\\.\\d+)?)";
const UNIT_WORD = "(?:bottles?|btls?|cans?|kegs?|bag[\\s-]*in[\\s-]*box(?:es)?|boxes|cases?|packages?|ml|millilit(?:er|re)s?)\\b";
const UNIT = `(?:sealed\\s+)?(${UNIT_WORD})`;
/** Words that open a correction: "no, it was 6 bottles". */
const LEAD = "(?:(?:yes|yeah|yep|no|ok|okay|actually|sorry|but|and|oh|only|just|i\\s+mean|i\\s+meant)\\b[\\s,]*)*";
const SAID = "(?:it\\s+was|it\\s+is|it['’]?s|that\\s+was|there\\s+(?:were|are)|make\\s+it|(?:change|set)\\s+it\\s+to|(?:it\\s+)?should\\s+be|we\\s+got|(?:i\\s+|we\\s+)?(?:counted|received))\\s+(?:(?:just|only)\\s+)?";

const CLEAR = new RegExp(`^\\s*${LEAD}(${SAID})?${NUMBER}\\s*${UNIT}\\s*(?:(?:of\\b|,)|(?=(?:in|at|from)\\b)|(?=[\\s.!]*$))(.*)$`, "i");
const BARE = new RegExp(`^\\s*${LEAD}(?:${SAID})?${NUMBER}\\s*(?:${UNIT})?\\s*(?:in\\s+all|in\\s+total|instead)?[\\s.!]*$`, "i");
const AGAIN = new RegExp("^\\s*(?:(?:no|sorry|actually|ok|okay|and|but|so)[\\s,]+)*(?:(?:i|we)(?:['’]ve)?\\s+)?(?:(?:have|just|only|also)\\s+)*"
  + `(${COUNT_VERB}|received?|got)\\s+(?:(?:just|only)\\s+)*(\\d+(?:\\.\\d+)?)\\s*(?:${UNIT})?\\s*(of\\b)?(.*)$`, "i");

export function unitOf(raw: string | undefined): SaidUnit {
  const unit = raw?.toLowerCase();
  if (!unit || unit.startsWith("package")) return null;
  if (unit.startsWith("bottle") || unit.startsWith("btl")) return "bottle";
  if (unit.startsWith("case")) return "case";
  if (unit.startsWith("ml") || unit.startsWith("milli")) return "ml";
  return unit.startsWith("can") ? "can" : unit.startsWith("keg") ? "keg" : "bag_in_box";
}

const CLOSER = /[\s,]+(?:please|thanks|thank\s+you|thx|cheers)[\s.!]*$/i;
/** The message without the "please" or "thanks" that ends it. */
export function withoutThanks(text: string): string {
  let rest = text;
  while (CLOSER.test(rest)) rest = rest.replace(CLOSER, "");
  return rest;
}

const NUMBER_WORDS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const SPELLED = new RegExp(`\\b(?:(the|that|this|which|other|same)\\s+)?(${NUMBER_WORDS.join("|")})(?=\\s+(?:sealed\\s+)?${UNIT_WORD})`, "gi");
const SPELLED_ALONE = new RegExp(`^(\\s*${LEAD}(?:${SAID})?)(${NUMBER_WORDS.join("|")})(?=\\s*(?:in\\s+all|in\\s+total|instead)?[\\s.!]*$)`, "i");
const digits = (word: string) => String(NUMBER_WORDS.indexOf(word.toLowerCase()) + 1);

/** "One bottle" is 1 bottle; "the one bottle" and "the 2019 one" pick. A number word on its own is an amount only where one was asked for. */
export function spellNumbers(text: string, alone: boolean): string {
  const spelled = text.replace(SPELLED, (whole, picks: string | undefined, word: string) => (picks ? whole : digits(word)));
  return alone ? spelled.replace(SPELLED_ALONE, (_, lead: string, word: string) => `${lead}${digits(word)}`) : spelled;
}

const LOOSE = new RegExp(`^\\s*${LEAD}(?:${SAID})?(?:(?:an?|no|zero|some|several|(?:a\\s+)?few|(?:a\\s+)?couple(?:\\s+of)?|half(?:\\s+an?)?)\\s+(?:sealed\\s+)?${UNIT_WORD}|one\\s*(?:,|of\\b))`, "i");
/** "A bottle of the 2019", "just one": it may be an amount, and it may not. */
export const maybeAmount = (text: string) => LOOSE.test(text) || /\b(?:just|only)\s+one\b/i.test(text);

/** The whole message is one amount: "12", "12 bottles", "it was 12 in all". */
export function bareAmount(text: string): SaidAmount | null {
  const found = BARE.exec(text);
  return found ? { value: found[1], unit: unitOf(found[2]) } : null;
}

export type AmountAgain = { counted: boolean; amount: SaidAmount; /** "3 bottles of …" */ of: boolean; rest: string };
/** "I counted 4 of the 2019", "received 6 bottles": the whole statement made again. */
export function amountAgain(text: string): AmountAgain | null {
  const found = AGAIN.exec(text);
  if (!found) return null;
  const [, verb, value, unit, of, rest] = found;
  return { counted: /count/i.test(verb), amount: { value, unit: unitOf(unit) }, of: of !== undefined, rest };
}

/**
 * An amount said again in so many words: "6 bottles of the 2019", "it was 6
 * bottles". "The Rack 2 bottles" and "the 750 bottles" say which ones, so a
 * number is an amount only where the message opens with it, and never when it
 * is a year or a listed size. When ml is what is being counted, a listed size
 * is an amount only after "it was". `unclear`: it could be either.
 */
export function clearAmount(text: string, options: readonly Option[], inMl: boolean): { amount?: SaidAmount; said?: boolean; rest: string; unclear?: true } {
  const found = CLEAR.exec(text);
  if (!found) return { rest: text };
  const [, said, value, unit, rest] = found;
  const amount = { value, unit: unitOf(unit) };
  const isSize = options.some((option) => option.volumeMl === Number(value));
  if (inMl && amount.unit === "ml") return isSize && !said ? { rest, unclear: true } : { amount, said: said !== undefined, rest };
  if (isYear(value) || isSize) return { rest: text };
  const named = options.some((option) => [...option.name, ...option.place, option.code].includes(value));
  if (named && !said && !/[\p{L}\p{N}]/u.test(rest)) return { rest: "", unclear: true };
  return { amount, said: said !== undefined, rest };
}
