import { unitOf, withoutThanks } from "../follow-up/amounts";
import { foldWords } from "../follow-up/options";
import { takeSize } from "../follow-up/read-words";
import type { ReceivingPackageKind } from "../receiving/receiving-handler";
import { COUNT_VERB, UNIT_WORD } from "../said-words";

/**
 * A count said as a plain statement. It is read by its whole shape: who
 * counted, the number, the container, the wine and the place, in that order.
 * `wineTokens` and `placeTokens` hold every other word, because each one has to
 * be found in stock before a count is prepared.
 */
export type CountIntentDraft = {
  kind: "count";
  quantity: number;
  rawQuantity: string;
  unit: "sealed" | "ml";
  rawQuery: string;
  wineTokens: string[];
  placeTokens: string[];
  isThisRef: boolean;
  /** The container that was said, when it was one. */
  container?: ReceivingPackageKind;
  /** The size that was said. */
  volumeMl?: number;
  /** Counted in cases: how many bottles that is has to be asked. */
  cases?: true;
  /** Open bottles were counted by number, and only what is left in each one can be. */
  opened?: true;
};

const NUMBER = "-?\\d+(?:\\.\\d+)?";
const TIME = "(?:today|tonight|(?:this|the)\\s+(?:morning|afternoon|evening)|(?:just|right)\\s+now|now|so\\s+far)";
const LEAD = `(?:(?:and|so|ok|okay|but|also|hey|hi|hello|well|please|actually|no|sorry|yes|yeah|yep|${TIME})[\\s,]+)*`;
/** "At the bar I counted 4": the place may come first, and it is never dropped. */
const PLACE_FIRST = "(?:(?:in|at|on)\\s+([^,.;:!?]+?)[\\s,]+(?=(?:i|we)\\b))?";
const COUNTER = "(?:(?:i|we)(?:['’]ve)?\\s+)?(?:(?:have|just|only|also|now)\\s+)*";
const STATEMENT = new RegExp(`^\\s*${LEAD}${PLACE_FIRST}${COUNTER}${COUNT_VERB}\\s+(${NUMBER})(?![\\d.,:/–—-]*\\d)(?=ml\\b|milli|[^\\p{L}\\p{N}]|$)(.*)$`, "iu");
const HOLDS_COUNT = new RegExp(`\\b${COUNT_VERB}\\s+${NUMBER}`, "i");

const STATE = "(sealed|unopened|closed|full|open|opened)\\s+";
/** "Of" makes the word before it a container. Without it, "4 Can Blau" and "4 Open Road" start with a name. */
const CONTAINED = new RegExp(`^\\s*(?:${STATE})?(${UNIT_WORD})(?:\\s+(of)\\b)?`, "i");
const STATE_ONLY = new RegExp(`^\\s*${STATE}of\\b`, "i");
/** "300 ml left in the bottle", before the wine. */
const IN_BOTTLE = /^\s*(?:(?:left|remaining)\b\s*)?(?:(?:in|of)\s+(the|this|that|an?|my|our)\s+(?:open(?:ed)?\s+)?(?:bottle|btl|one)\b)?/i;
const PAGE_REF = /^\s*(?:of\s+)?(?:(?:this|that|these|those|it)(?:\s+(?:bottle|btl|wine|one)s?)?|(?:the\s+)?(?:selected|current)\s+(?:bottle|btl|wine|one)s?)\s*$/i;
/** What may follow the wine or the place without changing either. */
const TAIL = new RegExp(`(?:^|[\\s,]+)(?:left|remaining|here|there|currently|altogether|in\\s+(?:stock|total|all|hand)|on\\s+hand|sitting|stored|${TIME})[\\s,]*$`, "i");
const UNIT_LAST = new RegExp(`\\s+(${UNIT_WORD})\\s*$`, "i");
const PLACE_CLAUSE = /(?:^|\s)(?:in|at|on)\s+([^?,.;!]+)$/i;
/** Join the words of a name without saying which one it is. */
const JOINING = new Set(["the", "of", "from", "by", "bottle", "bottles", "btl", "btls", "wine", "wines", "package", "packages", "vintage"]);
/** Before the wine these point at it. "A" stays, because "Cuvée A" and "A Cuvée" are names, unless what is left in "a Chablis" was counted. */
const LEADING = /^\s*(?:of\b\s*)?(?:(?:the|our|my|some|this|that|these|those)\b\s*)*/i, LEADING_ML = /^\s*(?:of\b\s*)?(?:(?:an?|the|our|my|some|this|that|these|those)\b\s*)*/i;
const PLACE_JOINING = new Set(["the", "my", "our", "in", "at", "on", "of"]);

function withoutTail(text: string): string {
  let rest = text.replace(/[\s.!,;]+$/, "");
  while (TAIL.test(rest)) rest = rest.replace(TAIL, "");
  return rest;
}

const placeWords = (text: string) => foldWords(text).filter((word) => !PLACE_JOINING.has(word));

/** One unit for "2 cases of Chablis" and "2 Chablis cases". A single "can" before a name, after another number than one, is part of the name. */
function takeUnit(text: string, quantity: number): { said?: string; state?: string; rest: string } {
  const first = CONTAINED.exec(text);
  const isName = first && first[3] === undefined && quantity !== 1 && /^(?:can|keg|case)$/i.test(first[2]);
  if (first && !isName) return { said: first[2], state: first[1], rest: text.slice(first[0].length) };
  const state = STATE_ONLY.exec(text);
  if (state) return { state: state[1], rest: text.slice(state[0].length) };
  const last = UNIT_LAST.exec(text);
  return last ? { said: last[1], rest: text.slice(0, last.index) } : { rest: text };
}

/**
 * Reads a message as one plain count. `unclear`: it says a count and more than
 * this can follow, such as a negative or a question. Null: it holds no count.
 */
export function readCount(raw: string): CountIntentDraft | { kind: "count_unclear" } | null {
  const text = withoutThanks(raw.trim());
  const found = text.includes("?") ? null : STATEMENT.exec(text);
  if (!found) return HOLDS_COUNT.test(raw) ? { kind: "count_unclear" } : null;
  const [, placeFirst = "", rawQuantity, after] = found;
  const quantity = Number(rawQuantity);
  const { said, state, rest } = takeUnit(withoutTail(after), quantity);
  const spoken = unitOf(said), inMl = spoken === "ml";
  const bottle = inMl ? IN_BOTTLE.exec(rest) : null;
  const placed = PLACE_CLAUSE.exec(rest.slice(bottle?.[0].length ?? 0));
  const named = rest.slice(bottle?.[0].length ?? 0, placed ? (bottle?.[0].length ?? 0) + placed.index : undefined);
  const winePart = withoutTail(named).replace(/\bnon[\s-]*vintage\b/gi, " NV ");
  const onPage = PAGE_REF.test(winePart) || (/^(?:this|that)$/i.test(bottle?.[1] ?? "") && winePart.trim() === "");
  const size = takeSize(winePart);
  const words = onPage ? [] : foldWords(size.rest.replace(inMl ? LEADING_ML : LEADING, " "))
    .filter((word) => !JOINING.has(word) && !(/^(?:sealed|unopened)$/.test(word) && !inMl) && !(/^(?:open|opened)$/.test(word) && inMl));
  const container = spoken === "case" || spoken === "ml" ? null : spoken;
  return {
    kind: "count", quantity, rawQuantity, unit: inMl ? "ml" : "sealed", rawQuery: raw.trim(),
    wineTokens: words, placeTokens: [...placeWords(placeFirst), ...placeWords(placed?.[1] ?? "")], isThisRef: onPage,
    ...(container ? { container } : {}), ...(size.volumeMl === undefined || onPage ? {} : { volumeMl: size.volumeMl }),
    ...(spoken === "case" ? { cases: true as const } : {}), ...(!inMl && /^open/i.test(state ?? "") ? { opened: true as const } : {}),
  };
}
