/**
 * Deterministic checks on the words the model says. No model reads them and no
 * retry spends the turn's fault budget: a reply either passes, or a fixed
 * sentence is shown in its place.
 *
 * - Internal tokens (`ref_N`, record ids) are stripped.
 * - A figure in the reply must appear in a quantity of a tool result of this
 *   turn, or in something the person wrote. Dates, times, ids and array
 *   lengths do not ground a stock figure; a sign is ignored on both sides.
 * - A claim that something was saved, received, poured or counted is refused:
 *   an answer never wrote anything (only a proposal does, and it ends the turn).
 * - Text after `KNOWLEDGE_LABEL` may hold wine facts, so figures there are not
 *   checked, but it may not state what the venue holds or what anything costs.
 */
import { claimsAWrite, plainText, statesVenueFact } from "./say-claims";

export const KNOWLEDGE_LABEL = "General wine knowledge, not from your records:";

export const SAY_REPLACED_TEXT = "I can’t back that reply with your records, so I’m not showing it. Open the screen for the exact figures.";
export const SAY_EMPTY_TEXT = "I didn’t get an answer to that. Please ask again.";

export type SayCheckReason = "figure" | "claim" | "knowledge" | "empty";
export type SayChecked = { text: string; replaced?: SayCheckReason };

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const REF_TOKEN = /\bref_\d+\b/g;
const NUMBER = /(?<![\d.,])\.?\d{1,3}(?:,\d{3})+(?:\.\d+)?|(?<![\d.,])\.?\d+(?:[.,]\d+)?/g;
const LIST_MARKER = /^[ \t]*\d{1,2}[.)][ \t]+/gm;
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}(?:[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g;
const CLOCK = /\b\d{1,2}:\d{2}\b/g;
const SECRET_KEY = /(?:^|_)id$|Ids?$|^asOf$|At$|Date|Time|cursor|token|revision|version/i;
const COST_KEY = /cost|price|amount|currency/i;

const UNITS = "bottles?|cases?|units?|magnums?|glass(?:es)?|pours?|packages?|left|remaining|in stock|on hand";
const ONES = "one|two|three|four|five|six|seven|eight|nine";
const BARE_ONES = "two|three|four|five|six|seven|eight|nine";
const SMALL: Readonly<Record<string, number>> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70,
  eighty: 80, ninety: 90, hundred: 100, dozen: 12,
};
const NUMBER_WORD = `(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:${ONES}))?|zero|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|dozen|(?:${BARE_ONES})(?:\\s+(?:dozen|hundred))?|one\\s+(?:dozen|hundred)|one(?=\\s+(?:bottles?|cases?|glass(?:es)?|magnums?|units?|pours?|packages?)\\b)|a\\s+dozen)`;
const SKIP = "(?:of|the|or|and|in|on|at|to|for|with|is|are|we|you|it)";
const WORD_COUNT = new RegExp(`\\b(${NUMBER_WORD})\\b(?:\\s+(?!${SKIP}\\b)[a-z]+){0,2}?\\s+(?:${UNITS})\\b`, "gi");

const normal = (figure: string): string => {
  const plain = /^\d+,\d{1,2}$/.test(figure) ? figure.replace(",", ".") : figure.replace(/,/g, "");
  return String(Number.parseFloat(plain));
};

const digitValue = (char: string): string => {
  let back = 0;
  for (let at = char.codePointAt(0)! - 1; /\p{Nd}/u.test(String.fromCodePoint(at)); at -= 1) back += 1;
  return String(back % 10);
};
/** Unicode digits become 0 to 9, and markdown marks and the time of day are taken out of the way of a figure. */
const plainFigures = (text: string): string => plainText(stripInternalTokens(text).normalize("NFKC")).replace(/\p{Nd}/gu, (char) => (/[0-9]/.test(char) ? char : digitValue(char)));

/** Strips ids and tokens, and the empty brackets they leave. */
export function stripInternalTokens(text: string): string {
  return text.replace(UUID, "").replace(REF_TOKEN, "").replace(/\(\s*\)|\[\s*\]/g, "").replace(/[ \t]{2,}/g, " ").replace(/ +([,.;:!?])/g, "$1").trim();
}

/** The words of a number phrase as one value: "twenty-four" is 24 and "two dozen" is 24. */
function wordValue(phrase: string): number {
  const parts = phrase.toLowerCase().split(/[\s-]+/);
  if (parts[0] === "a") return 12;
  let total = 0;
  for (const part of parts) {
    const value = SMALL[part] ?? 0;
    total = part === "dozen" || part === "hundred" ? (total || 1) * value : total + value;
  }
  return total;
}

const MONTH_DATE = /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/gi;

/** Figures, clock times and dates are read apart, so a date or a time never stands in for a count. */
function figuresIn(text: string): { figures: string[]; clocks: string[]; days: string[] } {
  let plain = plainFigures(text).replace(LIST_MARKER, "").replace(/(\d+(?:\.\d+)?)\s+dozen\b/gi, (_all, count: string) => String(Number(count) * 12));
  const dates = [...plain.matchAll(ISO_TIME)].map((found) => found[0]).concat([...plain.matchAll(MONTH_DATE)].map((found) => found[0]));
  plain = plain.replace(ISO_TIME, " ").replace(MONTH_DATE, " ");
  const clocks = [...plain.matchAll(CLOCK)].map((found) => found[0].padStart(5, "0"));
  plain = plain.replace(CLOCK, " ");
  const figures = [...plain.matchAll(NUMBER)].map((found) => normal(found[0].replace(/^\./, "0."))).filter((figure) => figure !== "NaN");
  return { figures, clocks, days: dates.flatMap((day) => day.match(/\d+/g) ?? []).map((part) => String(Number(part))) };
}

/** What a reply may say figures from: this turn's tool quantities and what the person wrote. */
export type SayGrounding = {
  addTool(data: unknown, evidence: readonly { label?: string }[], options?: { canSeeCost?: boolean }): void;
  addPerson(text: string): void;
  has(figure: string): boolean;
  hasClock(clock: string): boolean;
  hasDay(day: string): boolean;
};

export function sayGrounding(): SayGrounding {
  const known = new Set<string>();
  const clocks = new Set<string>();
  const days = new Set<string>();
  const addText = (text: string) => {
    const found = figuresIn(text);
    found.figures.forEach((figure) => known.add(figure));
    found.clocks.forEach((clock) => clocks.add(clock));
    found.days.forEach((day) => days.add(day));
  };
  // A timestamp gives its date and its clock to times and dates only, never to a count.
  const addTimestamp = (text: string) => {
    for (const found of text.matchAll(ISO_TIME)) {
      (found[0].match(/\d+/g) ?? []).forEach((part) => days.add(String(Number(part))));
      if (found[1]) clocks.add(found[1]);
    }
  };
  const walk = (value: unknown, depth: number, key: string, canSeeCost: boolean): void => {
    if (depth > 12 || (!canSeeCost && COST_KEY.test(key))) return;
    if (typeof value === "string") {
      addTimestamp(value);
      if (!SECRET_KEY.test(key)) addText(value.replace(UUID, ""));
    } else if (typeof value === "number") {
      if (!SECRET_KEY.test(key)) known.add(normal(String(Math.abs(value))));
    } else if (Array.isArray(value)) value.forEach((item) => walk(item, depth + 1, key, canSeeCost));
    else if (typeof value === "object" && value !== null) Object.entries(value).forEach(([name, item]) => walk(item, depth + 1, name, canSeeCost));
  };
  return {
    addTool(data, evidence, options) {
      walk(data, 0, "", options?.canSeeCost !== false);
      evidence.forEach((entry) => {
        if (typeof entry.label === "string") addText(entry.label);
      });
    },
    addPerson: addText,
    has: (figure) => known.has(figure),
    hasClock: (clock) => clocks.has(clock),
    hasDay: (day) => days.has(day),
  };
}

function ungroundedFigure(text: string, grounding: SayGrounding): boolean {
  const found = figuresIn(text);
  if (found.figures.some((figure) => !grounding.has(figure))) return true;
  if (found.clocks.some((clock) => !grounding.hasClock(clock))) return true;
  if (found.days.some((day) => !grounding.hasDay(day) && !grounding.has(day))) return true;
  return [...plainFigures(text).matchAll(WORD_COUNT)].some((match) => !grounding.has(String(wordValue(match[1]))));
}

/** Runs every check on one reply. A reply that fails any is replaced whole. */
export function checkSay(raw: string, grounding: SayGrounding): SayChecked {
  const text = stripInternalTokens(raw);
  if (!text) return { text: SAY_EMPTY_TEXT, replaced: "empty" };
  const at = text.indexOf(KNOWLEDGE_LABEL);
  const records = at < 0 ? text : text.slice(0, at);
  const knowledge = at < 0 ? "" : text.slice(at + KNOWLEDGE_LABEL.length);
  if (claimsAWrite(records + "\n" + knowledge)) return { text: SAY_REPLACED_TEXT, replaced: "claim" };
  if (ungroundedFigure(records, grounding)) return { text: SAY_REPLACED_TEXT, replaced: "figure" };
  if (at >= 0 && statesVenueFact(knowledge)) return { text: SAY_REPLACED_TEXT, replaced: "knowledge" };
  return { text };
}
