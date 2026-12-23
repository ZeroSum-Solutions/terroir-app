import { takeReference } from "../receiving/reference";
import { COUNT_VERB } from "../said-words";
import { isYear, tokensIn, unitOf, type Token } from "./tokens";
import type { Amount } from "./unused";

/**
 * One count or one delivery, said in one message. Nothing that was said is
 * left out of `tokens`: a card is made only once `readAgainst` has accounted
 * for all of them.
 */
export type Statement = {
  kind: "count" | "receive";
  /** Every word after the action, and a place said before it. */
  tokens: Token[];
  /** The amount with its unit. A number with no unit is no amount yet: "I counted 19 Crimes". */
  amount?: Amount;
  /** The delivery's reference. */
  ref?: string;
  /** There is a reference, and it isn't one clear code. */
  isRefUnclear?: true;
};

const NOW = "(?:today|tonight|this\\s+(?:morning|afternoon|evening)|(?:just|right)\\s+now|now|so\\s+far)";
const LEAD = `(?:(?:and|so|ok|okay|also|hey|hi|hello|well|please|actually|sorry|${NOW})[\\s,]+)*`;
const PERSON = "(?:(?:i|we)(?:['’]ve|\\s+have)?\\s+)?(?:(?:just|only|also|now)\\s+)*";
/** What makes the words after the action an amount, also one that can't be used. */
const AMOUNT = "(?=[-–$€£]?\\.?\\d|(?:about|around|roughly|between|half|an?|one|two|three|four|five|six|several|few|minus)\\s+(?:\\d|an?\\s+dozen|dozen))";
const COUNTED = new RegExp(`^\\s*${LEAD}((?:in|at|on)\\s+[^.;:!?]+?[\\s,]+)??${PERSON}${COUNT_VERB}\\s*[:,]?\\s+${AMOUNT}`, "i");
const RECEIVED = new RegExp(`^\\s*${LEAD}((?:in|at|on)\\s+[^.;:!?]+?[\\s,]+)??(?:(?:can|could)\\s+you\\s+|let['’]?s\\s+)?(?:please\\s+)?${PERSON}(?:receive[ds]?|receiving|log\\s+(?:a\\s+)?(?:receipt|delivery)\\s+of)\\s*[:,]?\\s+${AMOUNT}`, "i");
const HOLDS_COUNT = new RegExp(`\\b${COUNT_VERB}\\s+-?\\d`, "i");
/** What follows an amount in ml. Anything else makes it a size: "750 ml Chablis". */
const AFTER_ML = /^(?:of|left|remaining|in|open|this|that)$/;
const PLACED = /^(?:in|at|on|from|into|to)$/;

/** Marks the amount at the start: a whole number with its unit, or a bare number that may as well be the name's. */
export function withAmount(tokens: Token[], inMl: boolean): { tokens: Token[]; amount?: Amount } {
  const [first, second] = tokens;
  if (inMl && first?.kind === "size" && /m/i.test(first.raw) && (second === undefined || AFTER_ML.test(second.text))) {
    return { tokens: [{ ...first, role: "amount", text: "ml" }, ...tokens.slice(1)], amount: { value: Number(first.text), unit: "ml" } };
  }
  if (first?.kind !== "number") return { tokens };
  let at = 1;
  while (tokens[at] && (tokens[at].kind === "size" || /^(?:sealed|unopened|open|opened|magnums?)$/.test(tokens[at].text))) at += 1;
  const { text: word, kind } = tokens[at] ?? {}, next = tokens[at + 1]?.text, long = tokens.slice(at, at + 3).map((token) => token.text).join("");
  const count = /^bagsinbox$|^baginbox(?:es)?$/.test(long) ? 3 : 1;
  const unit = kind === "word" ? unitOf(count === 3 ? long : word) : null;
  const before = tokens.slice(1, at), magnum = before.findIndex((token) => /^magnums?$/.test(token.text));
  // "4 Can Blau" and "4 Case Basse" may start with a name. "4 bottles" and "a can of" don't.
  const isUnit = unit !== null && (count === 3 || !/^(?:can|keg|case)$/.test(word!) || next === undefined || next === "of" || PLACED.test(next));
  const isMagnum = magnum >= 0 && (isUnit || word === "of" || tokens[magnum + 1].text === "magnums");
  if (!isUnit && !isMagnum) return { tokens: [{ ...first, role: "lead" }, ...tokens.slice(1)] };
  const marked = tokens.map((token, index): Token => (index === 0 || (isUnit && index >= at && index < at + count) ? { ...token, role: "amount", ...(index === at && count === 3 ? { text: "boxes" } : {}) }
    : isMagnum && index === magnum + 1 ? { ...token, isSize: true } : token));
  return { tokens: marked, amount: { value: Number(first.text), unit: isUnit ? unit : "bottle" } };
}

/** "4 Chablis": until an amount is given, a first number may be one. A year never is. */
export const amountIn = ({ tokens: [first], amount }: Pick<Statement, "tokens" | "amount">): Amount | undefined =>
  amount ?? (first?.role === "lead" && !isYear(first.text) ? { value: Number(first.text), unit: null } : undefined);

/** `unclear`: it says a count, and not as one plain statement. Null: it says none. */
export function readCount(raw: string): Statement | "unclear" | null {
  const found = COUNTED.exec(raw);
  if (!found || /\?/.test(raw)) return HOLDS_COUNT.test(raw) ? "unclear" : null;
  const { tokens, amount } = withAmount(tokensIn(raw.slice(found[0].length)), true);
  return { kind: "count", tokens: [...tokens, ...tokensIn(found[1] ?? "")], ...(amount ? { amount } : {}) };
}

export function readDelivery(raw: string): Statement | null {
  // "Can you receive 6 bottles of Nebbiolo?" asks for it. Any other question mark is one.
  const { text, ref, unclear } = takeReference(/^[^?]*\b(?:can|could)\s+you\s/i.test(raw) ? raw.replace(/\?\s*$/, "") : raw), found = RECEIVED.exec(text);
  if (!found) return null;
  const { tokens, amount } = withAmount(tokensIn(text.slice(found[0].length)), false);
  return {
    kind: "receive", tokens: [...tokens, ...tokensIn(found[1] ?? "")], ...(amount ? { amount } : {}), ...(ref === undefined ? {} : { ref }), ...(unclear ? { isRefUnclear: true as const } : {}),
  };
}

/** An answer to "how many": one whole number, alone or with its unit. */
export function readAmount(raw: string): Amount | null {
  const tokens = tokensIn(raw).filter(({ text }) => !/^(?:please|thanks|thank|you|sealed)$/.test(text));
  const [first, second, ...more] = tokens;
  if (first?.kind === "size") return tokens.length === 1 && /m/i.test(first.raw) ? { value: Number(first.text), unit: "ml" } : null;
  if (first?.kind !== "number" || more.length > 0) return null;
  const unit = second === undefined ? null : unitOf(second.text);
  return second !== undefined && unit === null ? null : { value: Number(first.text), unit };
}
