import type { CostCurrency } from "./cost";

/**
 * A new cost in another currency than the venue's (0185, STOCK_CURRENCY_MISMATCH). The ledger looks for a repeated
 * request first, so this refusal proves that nothing is in stock under that request, however often it was sent.
 */
export const CURRENCY_REFUSAL_CODE = "stock_currency_mismatch";

/** `venue` is null when the venue's currency isn't known for certain; then none is named. No amount is ever repeated. */
export function currencyRefusalWords(venue: CostCurrency | null): string {
  return venue ? `Not saved: this venue records costs in ${venue}, and this cost is in another currency. Enter the cost in ${venue}, check the amount, then save again.`
    : "Not saved: this cost isn’t in the currency this venue uses. Look up the currency in the venue’s settings, enter the cost in it, then save again.";
}
