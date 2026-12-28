/** Reads the numbers and amounts of a cellar sheet as text, by their digits. What could mean two things is not read at all. */

const CODES = new Set(Intl.supportedValuesOf("currency"));
/** The dollars that name their country. A bare "$" can be any currency written with it. */
const NAMED_DOLLARS: Record<string, string> = { "US$": "USD", "CA$": "CAD", "C$": "CAD", "AU$": "AUD", "A$": "AUD", "NZ$": "NZD", "HK$": "HKD", "S$": "SGD", "MX$": "MXN" };
const DOLLARS = ["USD", "CAD", "AUD", "NZD", "HKD", "SGD", "TWD", "MXN", "ARS", "CLP", "COP", "UYU"];
const SYMBOLS: Record<string, string[]> = { "$": DOLLARS, "€": ["EUR"], "£": ["GBP"], "¥": ["JPY", "CNY"] };
const TOKEN = /[A-Z]{1,2}\$|[$€£¥]|[A-Z]{3}(?![A-Z])/gi;
const bare = (value: string) => value.replace(/\s/g, "");

/**
 * "1,234.50" → "1234.50". Null for anything but a bare number. `commas` is for a file that separates its columns with semicolons,
 * which is how a spreadsheet saves a list where the comma is the decimal mark: there "1,234" and "1.234" can mean either.
 */
export function numberIn(value: string, commas = false): string | null {
  const spaced = value.trim();
  // A space may only stand between thousands: "1 234" is one number, "12 13" is two.
  if (/\s/.test(spaced) && !/^\d{1,3}(\s\d{3})+([.,]\d+)?$/.test(spaced)) return null;
  const text = bare(spaced);
  if (/^\d+,\d{1,2}$|^0,\d+$/.test(text)) return text.replace(",", ".");
  if (commas) {
    if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text)) return text.replace(/\./g, "").replace(",", ".");
    if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(text)) return null;
  }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return text.replace(/,/g, "");
  return /^(\d+(\.\d*)?|\.\d+)$/.test(text) ? text : null;
}

/** The currency marks in a text: "$", "CA$", "EUR". Other words are none. */
export function currencyMarks(value: string): string[] {
  return (bare(value).toUpperCase().match(TOKEN) ?? []).filter((mark) => mark in NAMED_DOLLARS || mark in SYMBOLS || CODES.has(mark));
}

/** An amount of money, with the currency marks in front of and behind it. Null when there is anything else beside the number. */
export function moneyIn(value: string, commas = false): { amount: string; marks: string[] } | null {
  const [, before, middle, after] = /^([^\d.,]*)([\d.,\s]*)([^\d.,]*)$/.exec(value) ?? [];
  const amount = middle ? numberIn(middle, commas) : null;
  if (amount === null) return null;
  const marks = [before, after].flatMap(currencyMarks);
  return marks.join("") === bare(before + after).toUpperCase() ? { amount, marks } : null;
}

/** True when a mark can stand for this currency. "$12 CAD" has two marks, and both have to. */
export function markFits(mark: string, currency: string): boolean {
  return SYMBOLS[mark]?.includes(currency) ?? (NAMED_DOLLARS[mark] ?? mark) === currency;
}

/** An amount in the currency's smallest unit, by its digits and never as a fraction, so no cent is lost on the way. */
export function minorUnits(text: string, digits: number): { minor: bigint; rounded: boolean } {
  const [whole, part = ""] = text.split(".");
  const kept = part.slice(0, digits).padEnd(digits, "0");
  const rest = part.slice(digits);
  const minor = BigInt(`${whole || "0"}${kept}`) + (rest !== "" && rest[0] >= "5" ? BigInt(1) : BigInt(0));
  return { minor, rounded: /[1-9]/.test(rest) };
}

export function currencyDigits(currency: string): number {
  return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
}
