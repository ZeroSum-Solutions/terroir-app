import {
  saveVenueSettingsResultSchema, venueSettingsViewSchema,
  type SaveVenueSettingsResult, type VenueSettingsView,
} from "@/domains/pilot/venue-settings/contract";
import { matchesSave, sameScope } from "@/domains/pilot/venue-settings/save-request";
import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";

import { sendSetup, UNREADABLE, type Sent } from "../setup-api";
import type { PendingSave } from "./pending-save";

export const VENUE_SETTINGS_API = "/api/pilot/setup/venue-settings";
const unreadable = (kind: keyof typeof UNREADABLE) => ({ ok: false, status: 502, code: "SETUP_UNREADABLE", message: UNREADABLE[kind] }) as const;

/** What is stored now. Settings of another venue, or read for another account than the one named, are never given back. */
export async function readSettings(scope: VenueScope, account: string | null, signal?: AbortSignal): Promise<Sent<VenueSettingsView>> {
  const query = new URLSearchParams({ businessId: scope.businessId, venueId: scope.venueId });
  const sent = await sendSetup(`${VENUE_SETTINGS_API}?${query}`, venueSettingsViewSchema, { signal });
  if (!sent.ok) return sent;
  return sameScope(scope, sent.data) && (account === null || sent.data.accountId === account) ? sent : unreadable("read");
}

/** Sends one save. A success that does not match it confirms nothing, so the outcome stays unknown. */
export async function sendSave({ request, base }: PendingSave): Promise<Sent<SaveVenueSettingsResult>> {
  const sent = await sendSetup(VENUE_SETTINGS_API, saveVenueSettingsResultSchema, { body: request });
  return sent.ok && !matchesSave(request, sent.data, base) ? unreadable("send") : sent;
}
