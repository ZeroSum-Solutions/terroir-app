/**
 * The questions the guided model asks when a request needs one more detail.
 * The next message is read as an answer only when the reply before it opens
 * with one of these. Openings, not whole replies: a stored reply is clipped.
 */
export const COUNT_WHICH = "More than one matches. Which one did you count?";
export const COUNT_WHICH_AGAIN = "Nothing there fits that answer. Which one did you count?";
export const COUNT_CONFIRM = "This one wasn’t on the last list. Is it the one you counted?";
export const COUNT_AMOUNT = "Give a whole number for";

export type OpenQuestion = {
  about: "count" | "receive";
  /** What an answer gives: more words for the wine, the wine's words all over again, or only an amount. */
  wants: "words" | "new_words" | "amount";
  /** The reply said the last answer fitted nothing, so that answer is left out from here on. */
  dropped?: true;
};

const QUESTIONS: readonly (OpenQuestion & { opens: RegExp })[] = [
  { opens: new RegExp(`^${COUNT_WHICH.replace("?", "\\?")}`), about: "count", wants: "words" },
  { opens: new RegExp(`^${COUNT_WHICH_AGAIN.replace("?", "\\?")}`), about: "count", wants: "words", dropped: true },
  { opens: new RegExp(`^${COUNT_CONFIRM.replace("?", "\\?")}`), about: "count", wants: "words" },
  { opens: new RegExp(`^${COUNT_AMOUNT} `), about: "count", wants: "amount" },
  { opens: /^(?:\d+ wines match that\.|More than one wine matches “[^\n]*”\.) Which one arrived\?/, about: "receive", wants: "words" },
  { opens: /^Nothing there fits that answer\. Which one arrived\?/, about: "receive", wants: "words", dropped: true },
  { opens: /^The closest wine on your list is /, about: "receive", wants: "new_words" },
  { opens: /^(?:Cases hold different numbers, so say how many |Say how many arrived as a whole number)/, about: "receive", wants: "amount" },
];

export function questionIn(reply: string): OpenQuestion | null {
  const found = QUESTIONS.find(({ opens }) => opens.test(reply));
  return found ? { about: found.about, wants: found.wants, ...(found.dropped ? { dropped: true as const } : {}) } : null;
}
