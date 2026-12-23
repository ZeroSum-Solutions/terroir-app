import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import { amountAgain, clearAmount, isYear, maybeAmount, type SaidAmount } from "./amounts";
import type { Option } from "./options";
import type { UnusedWhy } from "./questions";
import { namesBin, readRest } from "./read-words";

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
  /** What it says the wine is not: "not the 2019". */
  not?: Answer;
  /** "Not that one": the wine shown is out. */
  rejects?: true;
  /** Why it can't be used as it stands. */
  problem?: UnusedWhy;
  /** Holds words the last reply did not show, so only the records can say whether it is an answer. */
  tentative: boolean;
};

export type Reading = {
  about: "count" | "receive";
  options: readonly Option[];
  /** The amount so far: saying it again changes nothing. */
  quantity: number;
  /** What is left in a bottle was counted, in ml. */
  inMl: boolean;
  /** Words no listed wine holds are let through, for the records to decide. */
  openWords: boolean;
};

/** A message that opens like this, or holds a question mark, asks something of its own. "Can" alone is the container. */
const ASKS = /\?|^\s*(?:(?:and|so|ok|okay|but|also|hey|please|actually)[\s,]+)*(?!cans?[\s.!]*$)(?:is|are|was|were|am|does|do|did|has|have|can|could|should|would|will|may|what|whats|which|when|where|who|why|how|any)\b/i;
/** "Open bottle 1a2b3c" is one of our own option lines; "open the 2019" is something to do. */
const OPENS_ONE = /^\s*open\b(?!\s+(?:one|bottle)\b)/i;
const SAYS_NO = /^\s*(?:no|nope)\b[\s,.]*/i;
const PAGE = /^\s*(?:this|that|these|it)(?:\s+(?:bottle|wine|one)s?)?(?:\s+(?:in|at)\b.*)?[\s.!]*$/i;

export const blank = (): Answer => ({ phrases: [], places: [], spots: [], vintages: [], codes: [], yes: false, no: false, tentative: false });
export const asksSomething = (text: string) => ASKS.test(text) || OPENS_ONE.test(text);

/** Whether an answer says anything about which wine it means. */
export function identifies(answer: Answer): boolean {
  return answer.label !== undefined || answer.volumeMl !== undefined || answer.kind !== undefined || answer.not !== undefined
    || [answer.phrases, answer.places, answer.spots, answer.vintages, answer.codes].some((said) => said.length > 0);
}

/** Whether it names a wine, not just a vintage, size, place or code. */
export const namesWine = (answer: Answer) => answer.phrases.some((phrase) => phrase.some((word) => /\p{L}/u.test(word)));

/** The name words it gives, once each. */
export const phraseWords = (answer: Answer) => [...new Set(answer.phrases.flat())].join(" ");

export type ReadAnswer = { answer: Answer; amount?: SaidAmount };

/**
 * Reads a message as an answer to the last reply, or says it isn't one (null).
 * Every word has to be part of a listed wine, a clear vintage, size, place or
 * code, or a word that carries nothing.
 */
export function readAnswer(text: string, reading: Reading): ReadAnswer | null {
  const line = text.trim().replace(/^-\s*/, "");
  if (reading.options.some((option) => option.label === line)) return { answer: { ...blank(), label: line } };
  if (asksSomething(text)) return null;
  const read = readStatement(text, reading);
  if (!read) return null;
  const { answer } = read;
  // "Yes, no" says neither, so it is never taken for a yes.
  if (SAYS_NO.test(text) || (answer.yes && /\bno\b/i.test(text))) answer.no = true;
  if (/^\s*(?:yes|yeah|yep)\b/i.test(text)) answer.yes = true;
  if (answer.problem === "unclear" && reading.inMl) answer.problem = "unclear_ml";
  if (!read.amount && !identifies(answer) && !answer.yes && !answer.rejects && !answer.problem && answer.sourceRef === undefined) return null;
  return read;
}

function readStatement(text: string, reading: Reading): ReadAnswer | null {
  const again = amountAgain(text);
  if (again) {
    // "I counted 4 of the 2019" leans on the wine already named. With a wine of its own, or "of this", it is a new request.
    const { counted, amount, of, rest } = again;
    if (counted !== (reading.about === "count") || (of && (PAGE.test(rest) || (counted && namesBin(rest, reading.options))))) return null;
    if (isYear(amount.value) && amount.unit === null) return named(readRest(`${amount.value} ${rest}`, { ...reading, openWords: false }), undefined, reading);
    // A delivery is never counted in ml, so there it is a size.
    const sized = !counted && amount.unit === "ml";
    const answer = readRest(sized ? `${amount.value} ml ${rest}` : rest, { ...reading, openWords: false });
    if (answer && counted && (amount.unit === "ml") !== reading.inMl) answer.problem = reading.inMl ? "ml" : "sealed";
    return named(answer, sized ? undefined : amount, reading);
  }
  const { amount, said, rest, unclear } = clearAmount(text, reading.options, reading.inMl);
  // "375 ml" is a size, listed or not, unless ml is what was counted.
  const sized = amount?.unit === "ml" && !reading.inMl;
  const answer = readRest((sized ? text : rest).replace(SAYS_NO, ""), reading);
  if (!answer) return null;
  if (sized && said && reading.about === "count") answer.problem = "sealed";
  if (unclear || (!amount && maybeAmount(text))) answer.problem = "unclear";
  return withAmount(answer, sized ? undefined : amount, reading);
}

const named = (answer: Answer | null, amount: SaidAmount | undefined, reading: Reading) =>
  (!answer || namesWine(answer) ? null : withAmount(answer, amount, reading));

/** An amount in a unit the request can't take is not used: the person is asked again. */
function withAmount(answer: Answer, amount: SaidAmount | undefined, { about, inMl }: Reading): ReadAnswer {
  if (!amount || answer.problem) return { answer };
  const container = amount.unit === "case" || amount.unit === "ml" || amount.unit === "bottle" ? undefined : amount.unit ?? undefined;
  if (container && !inMl) return { answer: { ...answer, kind: container }, amount };
  if (about === "receive") return { answer, amount };
  if (inMl) return amount.unit === "ml" ? { answer, amount } : { answer: { ...answer, problem: "ml" } };
  return amount.unit === null || amount.unit === "bottle" ? { answer, amount } : { answer: { ...answer, problem: "unclear" } };
}
