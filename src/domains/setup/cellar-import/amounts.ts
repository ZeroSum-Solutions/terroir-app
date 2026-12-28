/** Reads the numbers and amounts of a cellar sheet as text, by their digits. What could mean two things is not read at all. */

const MARK = /^(US\$|[A-Z]{3}|[$€£¥])|([A-Z]{3}|[$€£¥])$/i;
const bare = (value: string) => value.replace(/[\s\u00a0]/g, "");

/**
 * "$1,234.50" → "1234.50". Null when it isn't an amount. `commas` is for a file that separates its columns with semicolons,
 * which is how a spreadsheet saves a list where the comma is the decimal mark: there "1,234" and "1.234" can mean either.
 */
export function amountText(value: string, commas = false): string | null {
  const text = bare(value).replace(MARK, "").replace(MARK, "");
  if (/^\d+,\d{1,2}$|^0,\d+$/.test(text)) return text.replace(",", ".");
  if (commas) {
    if (/^\d{1,3}(\.\d{3})+,\d+$/.test(text)) return text.replace(/\./g, "").replace(",", ".");
    if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(text)) return null;
  }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) return text.replace(/,/g, "");
  return /^(\d+(\.\d*)?|\.\d+)$/.test(text) ? text : null;
}

/** The mark a cost carries, when it can't be the currency the costs are saved in. */
export function otherCurrency(value: string, currency: string): string | null {
  const text = bare(value).toUpperCase();
  const mark = MARK.exec(text)?.[0] ?? null;
  if (mark === null) return null;
  const fits = mark === "$" ? /D$|^(MXN|ARS|CLP|COP|UYU)$/.test(currency)
    : mark === "¥" ? ["JPY", "CNY"].includes(currency)
    : currency === ({ "US$": "USD", "€": "EUR", "£": "GBP" }[mark] ?? mark);
  return fits ? null : mark;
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
