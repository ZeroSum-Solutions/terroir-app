import {
  saveVenueSettingsResultSchema, venueSettingsViewSchema,
  type SaveVenueSettingsResult, type VenueSettingsView,
} from "@/domains/pilot/venue-settings/contract";
import { matchesSave, sameScope, type SaveVenueSettingsRequest } from "@/domains/pilot/venue-settings/save-request";
import { ACCOUNT_CHANGED } from "@/lib/pilot/account-contract";
import { sendSetup, UNREADABLE, type Sent } from "../setup-api";

export const VENUE_SETTINGS_API = "/api/pilot/setup/venue-settings";
/** How long a save may take. After that nobody knows if it was made, and the page says so. */
const SEND_LIMIT_MS = 20_000;
/** How long the words of a refusal may take. The refusal itself is known before them. */
const refusalWait = 1_000;
const unreadable = (kind: keyof typeof UNREADABLE) => ({ ok: false, status: 502, code: "SETUP_UNREADABLE", message: UNREADABLE[kind] }) as const;

/** Whose settings these are, and of which venue. Settings are only ever compared with others that agree on all three. */
export type Whose = Pick<VenueSettingsView, "accountId" | "businessId" | "venueId">;
export const sameWhose = (a: Whose, b: Whose) => a.accountId === b.accountId && sameScope(a, b);

/** What is stored now. Settings of another venue, or read for another account, are never given back. */
export async function readSettings(whose: Whose, signal?: AbortSignal): Promise<Sent<VenueSettingsView>> {
  const query = new URLSearchParams({ businessId: whose.businessId, venueId: whose.venueId });
  const sent = await sendSetup(`${VENUE_SETTINGS_API}?${query}`, venueSettingsViewSchema, { signal, refusalWait });
  if (!sent.ok || sameWhose(whose, sent.data)) return sent;
  return sent.data.accountId === whose.accountId ? unreadable("read") : { ok: false, status: 409, code: ACCOUNT_CHANGED, message: "Someone else is signed in on this device now." };
}

/** Sends one save made from `from`. A success that does not match it confirms nothing, so the outcome stays unknown. */
export async function sendSave(request: SaveVenueSettingsRequest, from: VenueSettingsView): Promise<Sent<SaveVenueSettingsResult>> {
  const body = { accountId: from.accountId, ...request };
  const sent = await sendSetup(VENUE_SETTINGS_API, saveVenueSettingsResultSchema, { body, signal: AbortSignal.timeout(SEND_LIMIT_MS), refusalWait });
  return sent.ok && !matchesSave(request, sent.data, from) ? unreadable("send") : sent;
}
