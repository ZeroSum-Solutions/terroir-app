import { minorDigits, type PriceCurrency } from "./money";

/**
 * Margin on the list price at the latest recorded cost. This is not what was earned on real sales: no sale is read.
 * Everything is a fraction of whole numbers and is rounded once, for the screen.
 */
export type MarginPrice = { amountMinor: string; currency: string; taxBasis: "before_tax" | "includes_tax" };
/** "differs": the latest delivery moment has costs in two currencies, and amounts are never compared across currencies. */
export type PackageCost = { amountMinor: string; currency: string; packageMl: number } | "differs";
export type MarginUnavailable = "no_price" | "no_cost" | "costs_differ" | "currency_mismatch" | "tax_included" | "invalid_size";

/** `profit` and `cost` are minor units times `parts`, so a glass of 150 ml from 750 ml stays exact. */
export type Margin =
  | { state: "known"; currency: string; profit: bigint; cost: bigint; price: bigint; parts: bigint }
  | { state: "unavailable"; reason: MarginUnavailable };

const ZERO = BigInt(0);
const unavailable = (reason: MarginUnavailable): Margin => ({ state: "unavailable", reason });
const wholeSize = (ml: number) => Number.isSafeInteger(ml) && ml > 0;

/** `pourMl` is null for a bottle. A price of zero has no margin share, so it counts as no price. */
export function marginOf(price: MarginPrice | null, pourMl: number | null, cost: PackageCost | null): Margin {
  if (!price || BigInt(price.amountMinor) <= ZERO) return unavailable("no_price");
  if (!cost) return unavailable("no_cost");
  if (cost === "differs") return unavailable("costs_differ");
  if (price.currency !== cost.currency) return unavailable("currency_mismatch");
  if (price.taxBasis !== "before_tax") return unavailable("tax_included");
  if (!wholeSize(cost.packageMl) || (pourMl !== null && (!wholeSize(pourMl) || pourMl > cost.packageMl))) return unavailable("invalid_size");
  const parts = pourMl === null ? BigInt(1) : BigInt(cost.packageMl);
  const used = pourMl === null ? BigInt(1) : BigInt(pourMl);
  const priceParts = BigInt(price.amountMinor) * parts, costParts = BigInt(cost.amountMinor) * used;
  return { state: "known", currency: price.currency, profit: priceParts - costParts, cost: costParts, price: priceParts, parts };
}

/** Nearest whole number, halves away from zero. */
function divideRounded(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < ZERO, size = negative ? -numerator : numerator;
  const rounded = (size * BigInt(2) + denominator) / (denominator * BigInt(2));
  return negative ? -rounded : rounded;
}

/** One decimal: "20.0%", "-4.2%". */
function percent(part: bigint, whole: bigint): string {
  const tenths = divideRounded(part * BigInt(1000), whole), size = tenths < ZERO ? -tenths : tenths;
  return `${tenths < ZERO ? "-" : ""}${size / BigInt(10)}.${size % BigInt(10)}%`;
}

export type MarginWords = { profitMinor: string; marginPercent: string; costPercent: string };

/** The rounded figures a page shows. `costPercent` is what the trade calls pour cost. */
export function roundedMargin(margin: Extract<Margin, { state: "known" }>): MarginWords {
  return { profitMinor: divideRounded(margin.profit, margin.parts).toString(),
    marginPercent: percent(margin.profit, margin.price), costPercent: percent(margin.cost, margin.price) };
}

export function marginLine(words: MarginWords, currency: PriceCurrency): string {
  return `${currency} ${minorDigits(BigInt(words.profitMinor), currency)}, ${words.marginPercent} of the price`;
}

/** Receiving does not record whether a cost includes tax, so the page says what a margin assumes. */
export const COST_TAX_WORDS = "Margins assume the recorded cost is before tax.";

export const MARGIN_UNAVAILABLE_WORDS: Record<MarginUnavailable, string> = {
  no_price: "No price yet",
  no_cost: "No cost recorded yet",
  costs_differ: "The latest delivery has costs in two currencies",
  currency_mismatch: "The cost is in another currency",
  tax_included: "The price includes tax, so the margin can't be worked out",
  invalid_size: "The glass and bottle sizes don't fit together",
};

/** Lowest margin share first, compared exactly; prices without a margin come last. */
export function compareByLowestMargin(left: Margin, right: Margin): number {
  if (left.state !== "known" || right.state !== "known") return (left.state === "known" ? 0 : 1) - (right.state === "known" ? 0 : 1);
  const difference = left.profit * right.price - right.profit * left.price;
  return difference < ZERO ? -1 : difference > ZERO ? 1 : 0;
}
