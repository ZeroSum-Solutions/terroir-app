import { HISTORY_MAX, priceSchema, type Price } from "@/domains/pilot/market/port";
import { COST_CURRENCY_EXPONENTS, costCurrencySchema, type CostCurrency } from "@/domains/pilot/receiving/cost";

import { samePrice } from "./market-words";

export const NOTE_MAX = 1000;
export const CURRENCIES = costCurrencySchema.options;
/** What a seller typed about a bottle, as it stands in the fields. `historyIds`: the lines of its history that are ticked, in the order of their ids, so the same ticks are always the same. */
export type ListingTyped = { amount: string; currency: CostCurrency | ""; note: string; historyIds: string[] };
export type ListingProblems = Partial<Record<keyof ListingTyped, string>>;
export const NOTHING: ListingTyped = { amount: "", currency: "", note: "", historyIds: [] };
const priceTyped = ({ amount, currency }: ListingTyped) => `${amount.trim()} ${currency}`.trim();
/** The three parts of a form, each true or false. */
export type Parts = { price: boolean; note: boolean; history: boolean };
export const UNTOUCHED: Parts = { price: false, note: false, history: false };
const wordsOf = (typed: ListingTyped, is: Parts) => {
  const { length } = typed.historyIds;
  return [
    is.price ? (typed.amount.trim() === "" ? typed.currency || "No price" : priceTyped(typed)) : "", is.note ? typed.note.trim() || "No note" : "",
    is.history ? (length === 0 ? "No line of its history" : `Ticked: ${length} ${length === 1 ? "line" : "lines"} of its history`) : "",
  ].filter((words) => words !== "").join("\n") || null;
};
/** What is typed in a new form as words to show, or null when nothing is. */
export const typedWords = (typed: ListingTyped) => wordsOf(typed, { price: priceTyped(typed) !== "", note: typed.note.trim() !== "", history: typed.historyIds.length > 0 });
export const isSame = (one: object | null, other: object | null) => JSON.stringify(one) === JSON.stringify(other);
/** What is still wrong after typing: nothing about a field that isn't as it was. An amount and its currency are one thing. */
export function stillWrong({ note, historyIds, ...ofPrice }: ListingProblems, was: Pick<ListingTyped, "amount" | "currency"> & Partial<ListingTyped>, now: typeof was): ListingProblems {
  return {
    ...(was.amount === now.amount && was.currency === now.currency ? ofPrice : {}), ...(note !== undefined && was.note === now.note ? { note } : {}),
    ...(historyIds !== undefined && was.historyIds?.length === now.historyIds?.length ? { historyIds } : {}),
  };
}
export type ListingChecked = { price: Price | null; note: string | null; historyIds: string[] };
type Said = Omit<ListingChecked, "historyIds"> & { own: Pick<ListingChecked, "historyIds"> | null };
/** What a listing doesn't say of a form. */
function unsaid({ price, note, own }: Said, typed: ListingTyped): Parts {
  const checked = checkListing({ ...typed, note: "", historyIds: [] });
  return { price: "problems" in checked || !samePrice(price, checked.price), note: note !== tidyNote(typed.note), history: !isSame(inOrder(own?.historyIds ?? []), typed.historyIds) };
}
/**
 * The parts that somebody has touched, after they typed once more. What they put back to what the listing says isn't touched any more.
 * Null for `listing` while a save is in doubt: nobody knows what it says then, so what they put back may not be in it.
 */
export function touchedBy(touched: Parts, was: ListingTyped, now: ListingTyped, listing: Said | null): Parts {
  const not = listing ? unsaid(listing, now) : { price: true, note: true, history: true };
  return {
    price: not.price && (touched.price || priceTyped(was) !== priceTyped(now)), note: not.note && (touched.note || was.note !== now.note),
    history: not.history && (touched.history || !isSame(was.historyIds, now.historyIds)),
  };
}
/** Whether a listing says all that was typed. */
export const says = (listing: Said, typed: ListingTyped) => isSame(unsaid(listing, typed), UNTOUCHED);
/** What somebody touched and the listing doesn't say, as words to show, also what they took away. Null when that is nothing. */
export function unsaidWords(listing: Said, { typed, touched }: { typed: ListingTyped; touched: Parts }): string | null {
  const not = unsaid(listing, typed), isEmptied = typed.amount.trim() === "";
  return wordsOf(isEmptied ? { ...typed, currency: "" } : typed, { price: not.price && touched.price, note: not.note && touched.note, history: not.history && touched.history });
}
export const inOrder = (ids: string[]) => [...ids].sort();

/**
 * The amount as whole minor units, or what is wrong with it. A comma or a point marks the decimals. A mark between thousands is
 * refused and never guessed at: "1,800" is a thousand times more in one country than in the next, also in a currency with three decimals.
 * There a zero after the third decimal makes it clear, because no thousands end in four digits.
 */
export function readAmount(typed: string, currency: CostCurrency): { price: Price } | { problem: string } {
  const [, whole = "", decimals = ""] = /^(\d+)(?:[.,](\d+))?$/.exec(typed.trim()) ?? [];
  const places = COST_CURRENCY_EXPONENTS[currency];
  if (places > 2 && decimals.length === 3 && /^[1-9]\d{0,2}$/.test(whole)) {
    return { problem: `This can mean two amounts. Write ${whole}${decimals} for the larger one, or ${whole}.${decimals.endsWith("0") ? decimals.slice(0, 2) : `${decimals}0`} for the smaller one.` };
  }
  const fraction = places > 2 && /^\d{3}0$/.test(decimals) ? decimals.slice(0, 3) : decimals;
  if (whole === "") return { problem: "Write the amount in digits only, such as 180 or 180.50." };
  if (fraction.length > places) {
    return { problem: places === 0 ? `${currency} has no decimals. Write the whole amount without marks, such as 18000.` : `${currency} has ${places} decimals. Leave out marks between thousands.` };
  }
  const amountMinor = (whole + fraction.padEnd(places, "0")).replace(/^0+/, "");
  if (amountMinor === "") return { problem: "Write an amount above zero." };
  const price = priceSchema.safeParse({ amountMinor, currency });
  return price.success ? { price: price.data } : { problem: "This amount is too large." };
}

/** A typed or pasted note as the port takes it: a tab is a space, and control characters and half letters go. Null when nothing is left. */
export function tidyNote(typed: string): string | null {
  return typed.replace(/\r\n?/g, "\n").replace(/\t/g, " ").replace(/(?!\n)[\p{Cc}\p{Cs}]/gu, "").trim() || null;
}

export function checkListing({ amount, currency, note, historyIds }: ListingTyped): ListingChecked | { problems: ListingProblems } {
  const problems: ListingProblems = {};
  let price: Price | null = null;
  if (amount.trim() !== "") {
    if (currency === "") problems.currency = "Choose the currency of your price.";
    else {
      const read = readAmount(amount, currency);
      if ("price" in read) price = read.price;
      else problems.amount = read.problem;
    }
  }
  const tidy = tidyNote(note);
  if (tidy !== null && tidy.length > NOTE_MAX) problems.note = `Shorten the note to ${NOTE_MAX} characters.`;
  if (historyIds.length > HISTORY_MAX) problems.historyIds = `You ticked ${historyIds.length} lines. Tick at most ${HISTORY_MAX}.`;
  return Object.keys(problems).length > 0 ? { problems } : { price, note: tidy, historyIds };
}
