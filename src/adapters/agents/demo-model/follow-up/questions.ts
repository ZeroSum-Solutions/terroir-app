/**
 * The questions the guided model asks when a request needs one more detail.
 * The next message is read as an answer only when the reply before it opens
 * with one of these. Openings, not whole replies: a stored reply is clipped.
 */
export const COUNT_WHICH = "More than one matches. Which one did you count?";
export const COUNT_AMOUNT = "Give a whole number for";
export const RECEIVE_AMOUNT = "Say how many arrived as a whole number";
export const CASES = "Cases hold different numbers, so say how many";
export const WHICH_HINT = "Answer with its number, or with its whole line:";

const MAX_LISTED = 6;
/** The choices, each with the number that answers for it. */
export function listed(labels: readonly string[]): string {
  const left = labels.length - MAX_LISTED;
  return [...labels.slice(0, MAX_LISTED).map((label, at) => `${at + 1}. ${label}`), ...(left > 0 ? [`${left} more ${left === 1 ? "isn’t" : "aren’t"} shown. To get to ${left === 1 ? "it" : "one of them"}, say it all again with more of the name.`] : [])].join("\n");
}

export type OpenQuestion = {
  about: "count" | "receive";
  /** What an answer gives. `which`: one of the listed choices. `amount`: a whole number. */
  wants: "which" | "amount";
};

const QUESTIONS: readonly (OpenQuestion & { opens: RegExp })[] = [
  { opens: /^More than one matches\. Which one did you count\?/, about: "count", wants: "which" },
  { opens: /^Give a whole number for /, about: "count", wants: "amount" },
  { opens: /^(?:\d+ wines match that\.|More than one wine matches “[^\n]*”\.) Which one arrived\?/, about: "receive", wants: "which" },
  { opens: /^(?:Cases hold different numbers, so say how many |Say how many arrived as a whole number)/, about: "receive", wants: "amount" },
];

export function questionIn(reply: string): OpenQuestion | null {
  const found = QUESTIONS.find(({ opens }) => opens.test(reply));
  return found ? { about: found.about, wants: found.wants } : null;
}
