import { priceSchema, type Price } from "@/domains/pilot/market/port";
import { COST_CURRENCY_EXPONENTS, costCurrencySchema, type CostCurrency } from "@/domains/pilot/receiving/cost";

import { samePrice } from "./market-words";

export const NOTE_MAX = 1000;
export const CURRENCIES = costCurrencySchema.options;
/** What a seller typed about a bottle, as it stands in the fields. */
export type ListingTyped = { amount: string; currency: CostCurrency | ""; note: string };
export type ListingProblems = Partial<Record<keyof ListingTyped, string>>;
/** The same as words to show, or null when nothing is typed. */
export const typedWords = ({ amount, currency, note }: ListingTyped) => [`${amount.trim()} ${currency}`.trim(), note.trim()].filter((words) => words !== "").join("\n") || null;
export const isSame = (one: object | null, other: object | null) => JSON.stringify(one) === JSON.stringify(other);
/** What is still wrong after typing: nothing about a field that isn't as it was. An amount and its currency are one thing. */
export function stillWrong({ note, ...ofPrice }: ListingProblems, was: Omit<ListingTyped, "note"> & { note?: string }, now: typeof was): ListingProblems {
  return { ...(was.amount === now.amount && was.currency === now.currency ? ofPrice : {}), ...(note !== undefined && was.note === now.note ? { note } : {}) };
}
export type ListingChecked = { price: Price | null; note: string | null };
/** Whether a listing says what was typed. */
export function says({ price, note }: ListingChecked, typed: ListingTyped): boolean {
  const checked = checkListing(typed);
  return !("problems" in checked) && samePrice(price, checked.price) && note === checked.note;
}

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

export function checkListing({ amount, currency, note }: ListingTyped): ListingChecked | { problems: ListingProblems } {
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
  return Object.keys(problems).length > 0 ? { problems } : { price, note: tidy };
}
