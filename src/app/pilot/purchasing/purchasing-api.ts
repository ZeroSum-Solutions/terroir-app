import { z } from "zod";

import { purchasingResponseSchema, type PurchasingResponse, type WindowDays } from "@/domains/analytics/market/history";
import { readFetch } from "@/lib/pilot/read-fetch";

export type VenueSelection = { businessId: string; venueId: string };
const contextSchema = z.object({ businessId: z.string(), venueId: z.string(), businessName: z.string(), venueName: z.string() });
export type VenueChoice = z.infer<typeof contextSchema>;

/** A read that never answers must not leave the screen saying "working" for ever. Longer than other screens' reads: up to 90 days of records are added up. */
export const READ_LIMIT_MS = 45_000;

type Withheld = Extract<PurchasingResponse, { status: "unavailable" }>;
export type PurchasingFigures = Extract<PurchasingResponse, { status: "available" }>;

export type PurchasingLoad =
  | { kind: "loaded"; data: PurchasingFigures }
  /** The server answered, and says why it gives no figures. */
  | { kind: "withheld"; message: string; canRetry: boolean }
  | { kind: "choices"; contexts: VenueChoice[] }
  /** Access changed while the figures were being read. Asking again gives the answer for the new access. */
  | { kind: "access-changed"; message: string }
  | { kind: "signed-out" } | { kind: "denied" } | { kind: "bad-link" } | { kind: "unavailable" };

/** What the server says to someone with no access here. Its other refusals name a change and ask for another try. */
const NO_ACCESS = "Pilot access is not assigned.";

export function purchasingHref(selection: VenueSelection): string {
  return `/pilot/purchasing?${new URLSearchParams({ businessId: selection.businessId, venueId: selection.venueId })}`;
}

function withheld(data: Withheld): PurchasingLoad {
  // Asking again helps only when the records moved. Too much history stays too much.
  return { kind: "withheld", message: data.message, canRetry: data.reason === "records_changed" };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Reads one venue's figures. An answer for another venue or another period is never shown as this one. */
export async function loadPurchasing(selection: VenueSelection | undefined, days: WindowDays, signal?: AbortSignal): Promise<PurchasingLoad> {
  const query = new URLSearchParams({ ...(selection ? { businessId: selection.businessId, venueId: selection.venueId } : {}), windowDays: String(days) });
  try {
    const response = await readFetch(`/api/pilot/purchasing?${query}`, { cache: "no-store", signal }, READ_LIMIT_MS);
    if (response.status === 401) return { kind: "signed-out" };
    if (response.status === 400) return { kind: "bad-link" };
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 403) {
      const refusal = z.object({ message: z.string().min(1) }).safeParse(body);
      return refusal.success && refusal.data.message !== NO_ACCESS
        ? { kind: "access-changed", message: refusal.data.message } : { kind: "denied" };
    }
    if (response.status === 409) {
      const choices = z.object({ code: z.literal("pilot_context_required"), contexts: z.array(contextSchema).min(1) }).safeParse(body);
      return choices.success ? { kind: "choices", contexts: choices.data.contexts } : { kind: "unavailable" };
    }
    const parsed = purchasingResponseSchema.safeParse(body);
    if (!response.ok || !parsed.success) return { kind: "unavailable" };
    const { scope, window } = parsed.data;
    if (window.days !== days || (selection && !(same(scope.tenantId, selection.businessId) && same(scope.venueId, selection.venueId)))) {
      return { kind: "unavailable" };
    }
    return parsed.data.status === "available" ? { kind: "loaded", data: parsed.data } : withheld(parsed.data);
  } catch {
    return { kind: "unavailable" };
  }
}
