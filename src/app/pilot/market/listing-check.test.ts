import { describe, expect, it } from "vitest";

import { marketCommandSchema } from "@/domains/pilot/market/port";

import { checkListing, readAmount, tidyNote } from "./listing-check";
import { amountText, bottleWords, dayWords, priceWords } from "./market-words";

const historyIds = ["00000000-0000-4000-8000-000000000003"];

describe("what a seller types", () => {
  it.each([
    ["180", "EUR", "18000"], ["180.5", "EUR", "18050"], ["180,50", "EUR", "18050"], [" 0.05 ", "USD", "5"], ["007", "GBP", "700"],
    ["18000", "JPY", "18000"], ["1.23", "KWD", "1230"], ["0,234", "KWD", "234"], ["1800", "KWD", "1800000"], ["12.3450", "KWD", "12345"], ["1234.567", "KWD", "1234567"], ["1,2340", "KWD", "1234"], ["9999999999.99", "EUR", "999999999999"],
  ] as const)("reads %j in %s to the last cent", (typed, currency, amountMinor) => {
    expect(readAmount(typed, currency)).toEqual({ price: { amountMinor, currency } });
  });

  it.each([
    ["1,800", "EUR", "EUR has 2 decimals. Leave out marks between thousands."], ["18,000", "JPY", "JPY has no decimals."], ["1.800,50", "EUR", "digits only"], ["1 800", "EUR", "digits only"],
    ["€180", "EUR", "digits only"], ["-5", "EUR", "digits only"], ["1e3", "EUR", "digits only"], ["180.", "EUR", "digits only"], [".5", "EUR", "digits only"],
    ["0", "EUR", "above zero"], ["0.00", "EUR", "above zero"], ["10000000000", "EUR", "too large"],
    ["1,800", "KWD", "Write 1800 for the larger one, or 1.80 for the smaller one."], ["12.345", "KWD", "Write 12345 for the larger one, or 12.3450 for the smaller one."],
    ["180.500", "KWD", "This can mean two amounts."], ["12.3456", "KWD", "KWD has 3 decimals."], ["12.3450", "EUR", "EUR has 2 decimals."],
  ] as const)("refuses %j in %s and never guesses", (typed, currency, words) => {
    expect(readAmount(typed, currency)).toEqual({ problem: expect.stringContaining(words) });
  });

  it.each([["EUR", "18050"], ["EUR", "5"], ["JPY", "18000"], ["KWD", "1800"], ["KWD", "234"], ["KWD", "12345"], ["KWD", "1230000"]] as const)("takes back its own words for an amount in %s (%s)", (currency, amountMinor) => {
    expect(readAmount(amountText({ amountMinor, currency }), currency)).toEqual({ price: { amountMinor, currency } });
  });

  it("lets a listing go without a price and a note", () => {
    expect(checkListing({ amount: "  ", currency: "EUR", note: " \n", historyIds })).toEqual({ price: null, note: null, historyIds });
    expect(checkListing({ amount: "", currency: "", note: "x".repeat(1000), historyIds })).toEqual({ price: null, note: "x".repeat(1000), historyIds });
  });

  it("asks for a currency beside an amount, and names every problem at once", () => {
    expect(checkListing({ amount: "180", currency: "", note: "x".repeat(1001), historyIds }))
      .toEqual({ problems: { currency: "Choose the currency of your price.", note: "Shorten the note to 1000 characters." } });
  });

  it("makes a note that the port takes from anything pasted", () => {
    const pasted = "\tKept cool\u0000\r\nin the\tcellar\ud83c 🍷\u0085";
    expect(tidyNote(pasted)).toBe("Kept cool\nin the cellar 🍷");
    const listing = checkListing({ amount: "", currency: "", note: pasted, historyIds });
    expect(marketCommandSchema.safeParse({ kind: "create_listing", bottleId: "00000000-0000-4000-8000-000000000001", wine: { wineId: "00000000-0000-4000-8000-000000000002", editionId: null }, ...listing }).success).toBe(true);
  });
});

describe("what a listing says", () => {
  it.each([
    [{ amountMinor: "180000", currency: "EUR" }, "EUR 1,800.00"], [{ amountMinor: "5", currency: "USD" }, "USD 0.05"], [{ amountMinor: "18000", currency: "JPY" }, "JPY 18,000"],
    [{ amountMinor: "1234", currency: "KWD" }, "KWD 1.234"], [{ amountMinor: "999999999999", currency: "GBP" }, "GBP 9,999,999,999.99"],
  ] as const)("writes %j as %s", (price, words) => {
    expect(priceWords(price)).toBe(words);
  });

  it("names a bottle, also without a vintage", () => {
    expect(bottleWords({ producer: "Clos Exemple", vintage: 2019 }, 750)).toBe("Clos Exemple, 2019, 750 ml");
    expect(bottleWords({ producer: "Clos Exemple", vintage: "non_vintage" }, 1500)).toBe("Clos Exemple, non-vintage, 1500 ml");
    expect(bottleWords({ producer: "Clos Exemple", vintage: null }, 750)).toBe("Clos Exemple, no vintage given, 750 ml");
    expect(dayWords("2027-01-25T12:00:00.000000Z", "en")).toBe("January 25, 2027");
  });
});
