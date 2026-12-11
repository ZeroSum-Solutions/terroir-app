import { z } from "zod";

/** Supported input currencies only; this is not a claim of complete ISO coverage. */
export const COST_CURRENCY_EXPONENTS = { USD: 2, EUR: 2, GBP: 2, CAD: 2, AUD: 2, JPY: 0, KWD: 3 } as const;
export const costCurrencySchema = z.enum(["USD", "EUR", "GBP", "CAD", "AUD", "JPY", "KWD"]);
export type CostCurrency = z.infer<typeof costCurrencySchema>;
export const MAX_COST_MINOR = BigInt("9223372036854775807");
const costMinorText = /^(0|[1-9][0-9]{0,18})$/;
export const costRecordReferenceSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i), revision: z.number().int().min(1).max(2147483647) });
export const receiptCostSchema = z.strictObject({
  costMinor: z.string().regex(costMinorText).refine(value => !costMinorText.test(value) || BigInt(value) <= MAX_COST_MINOR),
  currency: costCurrencySchema,
  basis: z.literal("per_package"),
});
export type ReceiptCost = z.infer<typeof receiptCostSchema>;

/** Decimal strings become exact minor units. No amount passes through Number or rounding. */
export function parseReceiptCost(amount: string, rawCurrency: string): ReceiptCost | null {
  const currency = costCurrencySchema.parse(rawCurrency);
  const text = amount.trim();
  if (text === "") return null;
  if (text.length > 24 || !/^[0-9]+(?:\.[0-9]+)?$/.test(text)) throw new Error("cost_amount_invalid");
  const [whole, fraction = ""] = text.split(".");
  const exponent = COST_CURRENCY_EXPONENTS[currency];
  if (fraction.length > exponent || exponent === 0 && text.includes(".")) throw new Error("cost_precision_invalid");
  const costMinor = BigInt(whole + fraction.padEnd(exponent, "0")).toString();
  return receiptCostSchema.parse({ costMinor, currency, basis: "per_package" });
}
export function formatReceiptCost(cost: ReceiptCost): string {
  const parsed = receiptCostSchema.parse(cost), exponent = COST_CURRENCY_EXPONENTS[parsed.currency];
  const digits = parsed.costMinor.padStart(exponent + 1, "0");
  const amount = exponent ? `${digits.slice(0, -exponent)}.${digits.slice(-exponent)}` : digits;
  return `${parsed.currency} ${amount} per package`;
}
