import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { venueCurrencyReader } from "@/adapters/pilot/venue-settings/venue-settings";
import { currencyRefusalWords } from "@/domains/pilot/receiving/currency-refusal";
import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";

/**
 * The words for a refused currency. The venue's currency is read only now, after the refusal, and a failed read never
 * changes the answer: the delivery was not saved. A currency equal to the one sent was changed meanwhile, so it isn't named.
 */
export async function currencyRefusalMessage(client: ReceivingDb, scope: VenueScope, sent: string | null): Promise<string> {
  try {
    const venue = await venueCurrencyReader(client)(scope);
    return currencyRefusalWords(venue.kind === "set" && venue.currency !== sent ? venue.currency : null);
  } catch { return currencyRefusalWords(null); }
}
