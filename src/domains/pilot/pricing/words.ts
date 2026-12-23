import { describeVolume } from "@/domains/setup/wine-csv";
import type { PriceSeries, PriceVersion, TaxBasis } from "./contract";
import { formatMinor } from "./money";

export const NO_PRICE = "No price yet";
export const NOT_SOLD = "Not sold this way";
export const TAX_WORDS: Record<TaxBasis, string> = { before_tax: "before tax", includes_tax: "tax included" };

export function servingWords(series: Pick<PriceSeries, "serving" | "pourMl">): string {
  return series.serving === "bottle" || series.pourMl === null ? "Bottle" : `Glass ${describeVolume(series.pourMl)}`;
}

/** A price in words. Missing is never shown as zero. */
export function priceWords(price: PriceVersion | null): string {
  if (!price) return NO_PRICE;
  return price.amountMinor === null || price.currency === null ? NOT_SOLD : formatMinor(price.amountMinor, price.currency);
}

/** Bottle first, then glasses from small to large. */
export function inServingOrder<T extends Pick<PriceSeries, "serving" | "pourMl">>(series: readonly T[]): T[] {
  return [...series].sort((left, right) => (left.pourMl ?? 0) - (right.pourMl ?? 0));
}

/** The prices in effect for one wine, for any screen: [] means "No price yet". */
export function pricesInEffect(prices: readonly PriceSeries[], packageId: string): { serving: string; price: string; tax: string }[] {
  return inServingOrder(prices.filter((item) => item.packageId === packageId && item.current && item.current.amountMinor !== null))
    .map((item) => ({ serving: servingWords(item), price: priceWords(item.current), tax: TAX_WORDS[item.current!.taxBasis!] }));
}

/** A moment in the venue's own time zone, or in UTC and saying so when the venue has none. */
export function venueTime(instant: string, timeZone: string | null, options: { dateOnly?: boolean } = {}): string {
  const style: Intl.DateTimeFormatOptions = options.dateOnly ? { dateStyle: "medium" } : { dateStyle: "medium", timeStyle: "short" };
  const text = new Intl.DateTimeFormat("en-GB", { ...style, timeZone: timeZone ?? "UTC" }).format(new Date(instant));
  return timeZone || options.dateOnly ? text : `${text} UTC`;
}
