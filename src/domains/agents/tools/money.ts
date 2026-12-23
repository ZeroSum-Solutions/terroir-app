/** How many digits follow the point, for the currencies a delivery cost can be typed in. A tool imports no other domain, so money.test.ts holds this to the receiving domain's own list. */
export const EXPONENTS = { USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, JPY: 0, KWD: 3 } as const;

/** "USD 12.50" from 1250 minor units, digit by digit. A currency whose minor unit isn't known keeps the number as recorded, and says so. */
export function moneyText(amountMinor: string | null, currency: string): string {
  if (amountMinor === null) return `${currency}, amount not worked out`;
  const exponent = Object.hasOwn(EXPONENTS, currency) ? EXPONENTS[currency as keyof typeof EXPONENTS] : undefined;
  if (exponent === undefined) return `${amountMinor} in the smallest unit of ${currency}`;
  const sign = amountMinor.startsWith("-") ? "-" : "", digits = amountMinor.replace("-", "").padStart(exponent + 1, "0");
  return `${currency} ${sign}${exponent === 0 ? digits : `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`}`;
}
