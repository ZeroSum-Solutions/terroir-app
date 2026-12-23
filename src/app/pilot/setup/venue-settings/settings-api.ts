import {
  saveVenueSettingsResultSchema, venueSettingsViewSchema,
  type SaveVenueSettingsResult, type VenueSettingsView,
} from "@/domains/pilot/venue-settings/contract";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import type { VenueScope } from "@/domains/pilot/venue-settings/currency-port";

import { requestKeyFor, sendSetup, settleRequestKey } from "../setup-api";

export const VENUE_SETTINGS_API = "/api/pilot/setup/venue-settings";
export const settingsUrl = (scope: VenueScope) => `${VENUE_SETTINGS_API}?${new URLSearchParams({ businessId: scope.businessId, venueId: scope.venueId })}`;

export type SaveAnswer =
  | { ok: true; data: SaveVenueSettingsResult }
  | { ok: false; status: number; code: string; message: string; current: VenueSettingsView | null };

/**
 * Sends the settings a person confirmed. A retry of the same values from the same version reuses its request key, so a
 * lost answer is given again instead of being saved twice. A refusal that depends on what is stored comes with it.
 */
export async function sendVenueSettings(account: string, scope: VenueScope, expectedVersion: number, settings: VenueSettingsValues, stillHere: () => boolean): Promise<SaveAnswer | null> {
  const slot = `venue-settings:${scope.venueId}`;
  const body = { businessId: scope.businessId, venueId: scope.venueId, expectedVersion, settings };
  const sent = await sendSetup(VENUE_SETTINGS_API, saveVenueSettingsResultSchema, { body: { ...body, requestKey: requestKeyFor(account, slot, body) } });
  if (!stillHere()) return null;
  settleRequestKey(account, slot, sent);
  if (sent.ok) return sent;
  if (sent.code !== "VENUE_SETTINGS_STALE" && sent.code !== "VENUE_CURRENCY_IN_USE") return { ...sent, current: null };
  // What is stored now, read after the refusal. Settings of another account are never shown here.
  const read = await sendSetup(settingsUrl(scope), venueSettingsViewSchema);
  if (!stillHere()) return null;
  return { ...sent, current: read.ok && read.data.accountId === account ? read.data : null };
}
