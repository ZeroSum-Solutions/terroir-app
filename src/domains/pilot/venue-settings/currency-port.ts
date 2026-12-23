import type { CostCurrency } from "@/domains/pilot/receiving/cost";

/**
 * The venue's currency for code that prices or totals something. "Not set" is an answer, not a failure: the caller says
 * so and refuses the price. It never falls back to a currency. A reader throws when the answer is not known.
 *
 * This is for reading. A database function that stores a price must read setup_internal.venue_currency again itself,
 * after setup_internal.lock_business, or the currency could change between this answer and the write.
 */
export type VenueCurrency = { kind: "set"; currency: CostCurrency } | { kind: "not_set" };
export type VenueScope = { businessId: string; venueId: string };
export type VenueCurrencyReader = (scope: VenueScope) => Promise<VenueCurrency>;

export function venueCurrencyOf(settings: { currency: CostCurrency | null }): VenueCurrency {
  return settings.currency === null ? { kind: "not_set" } : { kind: "set", currency: settings.currency };
}
