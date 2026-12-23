import { COST_CURRENCY_EXPONENTS, costCurrencySchema, type CostCurrency } from "@/domains/pilot/receiving/cost";

/** The currencies a venue can choose; the database keeps the same list. */
export const priceCurrencySchema = costCurrencySchema;
export type PriceCurrency = CostCurrency;

/** The database's own limit: 1 to 999,999,999,999 minor units. */
export const MAX_PRICE_MINOR = BigInt("999999999999");
export const priceMinorPattern = /^[1-9][0-9]{0,11}$/;

export type PriceProblem = "not_a_price" | "too_many_decimals" | "ambiguous" | "zero" | "too_large";
export type ParsedPrice = { kind: "empty" } | { kind: "price"; amountMinor: string } | { kind: "problem"; problem: PriceProblem };

/**
 * What a person typed, as whole minor units. 12, 12.5, 12.50 and 12,50 are read; spaces between digits, signs and
 * thousands separators are not. In a currency with three decimals "1,250" could mean either a thousand or a bit more
 * than one, so it is refused and never guessed. No step goes through a floating-point number.
 */
export function parsePrice(typed: string, currency: PriceCurrency): ParsedPrice {
  const text = typed.trim();
  if (text === "") return { kind: "empty" };
  const problem = (reason: PriceProblem): ParsedPrice => ({ kind: "problem", problem: reason });
  const match = /^([0-9]{1,24})(?:([.,])([0-9]{1,24}))?$/.exec(text);
  if (!match) return problem("not_a_price");
  const [, whole, separator, fraction = ""] = match;
  const exponent = COST_CURRENCY_EXPONENTS[currency];
  if (fraction.length > exponent) return problem("too_many_decimals");
  if (separator === "," && fraction.length === 3) return problem("ambiguous");
  const minor = BigInt(whole + fraction.padEnd(exponent, "0"));
  if (minor === BigInt(0)) return problem("zero");
  return minor > MAX_PRICE_MINOR ? problem("too_large") : { kind: "price", amountMinor: minor.toString() };
}

export function priceProblemWords(problem: PriceProblem, currency: PriceCurrency): string {
  const exponent = COST_CURRENCY_EXPONENTS[currency];
  switch (problem) {
    case "not_a_price": return exponent === 0 ? "Use a whole number, such as 1200." : "Use numbers only, such as 12 or 12.50.";
    case "too_many_decimals": return exponent === 0
      ? `${currency} has no decimals. Use a whole number, such as 1200.`
      : `${currency} has ${exponent} decimals at most, and no thousands separator.`;
    case "ambiguous": return "That could be read two ways. Use a point for decimals, such as 1.250, and no thousands separator.";
    case "zero": return "A price can't be zero. Leave it empty if you don't sell it this way.";
    case "too_large": return "That price is too large.";
  }
}

/** Minor units, negative ones included, as plain digits with the currency's own decimals: "12.50", "-3.00", "1200". */
export function minorDigits(amountMinor: bigint, currency: PriceCurrency): string {
  const exponent = COST_CURRENCY_EXPONENTS[currency];
  const negative = amountMinor < BigInt(0);
  const digits = (negative ? -amountMinor : amountMinor).toString().padStart(exponent + 1, "0");
  const text = exponent ? `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}` : digits;
  return negative ? `-${text}` : text;
}

/** "EUR 12.50". */
export function formatMinor(amountMinor: string, currency: PriceCurrency): string {
  return `${currency} ${minorDigits(BigInt(amountMinor), currency)}`;
}
