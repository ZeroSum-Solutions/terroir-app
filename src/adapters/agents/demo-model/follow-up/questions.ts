/**
 * The questions the guided model asks when a request needs one more detail.
 * The next message is read as an answer only when the reply before it opens
 * with one of these. Openings, not whole replies: a stored reply is clipped.
 */
export const COUNT_WHICH = "More than one matches. Which one did you count?";
export const COUNT_AMOUNT = "Give a whole number for";
export const NOTHING_FITS = "Nothing there fits that answer.";
export const NUMBER_UNCLEAR = "That number could be an amount or part of a name or place, so it wasn’t used. To change the amount, say “it was 6 bottles” with your own number.";
export const RECEIVE_AMOUNT = "Say how many arrived as a whole number";
export const CASES = "Cases hold different numbers, so say how many";

/** Why one wine is shown for a yes before anything is prepared. */
export const CONFIRM_WHY = {
  unlisted: "This one wasn’t on the last list.",
  unrecorded: "Its vintage isn’t recorded on your list.",
  left: "Only this one is left to choose from.",
  unsure: "This is only part of a name on the list.",
  elsewhere: "No place here has exactly the name you said.",
  differs: "This one differs from the vintage, size or container you said first.",
} as const;
export type ConfirmWhy = keyof typeof CONFIRM_WHY;

export type OpenQuestion = {
  about: "count" | "receive";
  /**
   * What an answer gives. `which`: words that pick from the list. `confirm`: a yes, or other words.
   * `new_words`: the wine named all over again. `amount`: a number. `bottles`: how many bottles the cases held.
   */
  wants: "which" | "confirm" | "new_words" | "amount" | "bottles";
  /** The last answer was not used, so it is left out from here on. */
  dropped?: true;
};

const literal = (text: string) => text.replace(/[.?*+^$()[\]{}|\\]/g, "\\$&");
const UNUSED = `(?:${literal(NOTHING_FITS)}|${literal(NUMBER_UNCLEAR)})`;
const WHY = `(?:${Object.values(CONFIRM_WHY).map(literal).join("|")})`;

const QUESTIONS: readonly (OpenQuestion & { opens: RegExp })[] = [
  { opens: new RegExp(`^${literal(COUNT_WHICH)}`), about: "count", wants: "which" },
  { opens: new RegExp(`^${UNUSED} Which one did you count\\?`), about: "count", wants: "which", dropped: true },
  { opens: new RegExp(`^${WHY} Is it the one you counted\\?`), about: "count", wants: "confirm" },
  { opens: new RegExp(`^${COUNT_AMOUNT} `), about: "count", wants: "amount" },
  { opens: /^(?:\d+ wines match that\.|More than one wine matches “[^\n]*”\.) Which one arrived\?/, about: "receive", wants: "which" },
  { opens: new RegExp(`^${UNUSED} Which one arrived\\?`), about: "receive", wants: "which", dropped: true },
  { opens: new RegExp(`^${WHY} Is it the one that arrived\\?`), about: "receive", wants: "confirm" },
  { opens: /^The closest wine on your list is /, about: "receive", wants: "new_words" },
  { opens: new RegExp(`^${CASES} `), about: "receive", wants: "bottles" },
  { opens: new RegExp(`^${RECEIVE_AMOUNT}`), about: "receive", wants: "amount" },
];

export function questionIn(reply: string): OpenQuestion | null {
  const found = QUESTIONS.find(({ opens }) => opens.test(reply));
  return found ? { about: found.about, wants: found.wants, ...(found.dropped ? { dropped: true as const } : {}) } : null;
}
