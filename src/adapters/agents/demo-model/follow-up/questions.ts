/**
 * The questions the guided model asks when a request needs one more detail.
 * The next message is read as an answer only when the reply before it opens
 * with one of these. Openings, not whole replies: a stored reply is clipped.
 */
export const COUNT_WHICH = "More than one matches. Which one did you count?";
export const COUNT_AMOUNT = "Give a whole number for";
const NOTHING_FITS = "Nothing there fits that answer.";
const NUMBER_UNCLEAR = "That number could be an amount or part of a name or place, so it wasn’t used. To change the amount, say “it was 6 bottles” with your own number.";
export const RECEIVE_AMOUNT = "Say how many arrived as a whole number";
export const CASES = "Cases hold different numbers, so say how many";

const NUMBER_UNCLEAR_ML = "That number could be what’s left, a size, or part of a name or place, so it wasn’t used. To change the amount, say “it was 200 ml” with your own number.";

/** Why the last answer was not used. The request stays as it was before it. */
export const UNUSED = {
  again: NOTHING_FITS,
  unclear: NUMBER_UNCLEAR,
  unclear_ml: NUMBER_UNCLEAR_ML,
  sealed: "You’re counting sealed bottles, so that answer wasn’t used. To count an open bottle, say what’s left in ml with the wine’s name.",
  ml: "You’re counting what’s left in an open bottle, in ml, so that answer wasn’t used. To count sealed bottles, say how many with the wine’s name.",
} as const;
export type UnusedWhy = keyof typeof UNUSED;

/** Why one wine is shown for a yes before anything is prepared. */
export const CONFIRM_WHY = {
  ...UNUSED,
  unlisted: "This one wasn’t on the last list.",
  unrecorded: "Its vintage isn’t recorded on your list.",
  left: "Only this one is left to choose from.",
  unsure: "This is only part of a name on the list.",
  elsewhere: "No place here has exactly the name you said.",
  differs: "This one differs from the vintage, size or container you said first.",
  partial: "Nothing on your wine list has exactly the name you said.",
  name_year: "That year is in its name, but isn’t its recorded vintage.",
  bare_number: "That number isn’t in its name, but it is its bottle size.",
  refused: "You said no to this one, but your answer fits it.",
  amount: "The amount is changed.",
  unnamed: "You didn’t name a wine.",
  wine_short: "“Left” or “remaining” isn’t in its name.",
  magnum: "“Magnum” is in its name, but it isn’t a 1,500 ml bottle.",
  open: "“Open” is in its name, but it can also say the bottles were opened.",
  letter_apart: "The single letter you said is somewhere else in its name.",
  other_letter: "The single letter in its name isn’t the one you said.",
  place_word: "Some of the words you said are only in its place, not in its name.",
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
const anyOf = (texts: readonly string[]) => `(?:${texts.map(literal).join("|")})`;
const NOT_USED = anyOf(Object.values(UNUSED));
const WHY = anyOf(Object.values(CONFIRM_WHY));

const QUESTIONS: readonly (OpenQuestion & { opens: RegExp })[] = [
  { opens: new RegExp(`^${literal(COUNT_WHICH)}`), about: "count", wants: "which" },
  { opens: new RegExp(`^${NOT_USED} Which one did you count\\?`), about: "count", wants: "which", dropped: true },
  { opens: new RegExp(`^${NOT_USED} Is it the one you counted\\?`), about: "count", wants: "confirm", dropped: true },
  { opens: new RegExp(`^${WHY} Is it the one you counted\\?`), about: "count", wants: "confirm" },
  { opens: new RegExp(`^${COUNT_AMOUNT} `), about: "count", wants: "amount" },
  { opens: /^(?:\d+ wines match that\.|More than one wine matches “[^\n]*”\.|Nothing on your wine list matches “[^\n]*” exactly\. These are the closest\.) Which one arrived\?/, about: "receive", wants: "which" },
  { opens: new RegExp(`^${NOT_USED} Which one arrived\\?`), about: "receive", wants: "which", dropped: true },
  { opens: new RegExp(`^${NOT_USED} Is it the one that arrived\\?`), about: "receive", wants: "confirm", dropped: true },
  { opens: new RegExp(`^${WHY} Is it the one that arrived\\?`), about: "receive", wants: "confirm" },
  { opens: /^The closest wine on your list is /, about: "receive", wants: "new_words" },
  { opens: new RegExp(`^${CASES} `), about: "receive", wants: "bottles" },
  { opens: new RegExp(`^${RECEIVE_AMOUNT}`), about: "receive", wants: "amount" },
];

export function questionIn(reply: string): OpenQuestion | null {
  const found = QUESTIONS.find(({ opens }) => opens.test(reply));
  return found ? { about: found.about, wants: found.wants, ...(found.dropped ? { dropped: true as const } : {}) } : null;
}
