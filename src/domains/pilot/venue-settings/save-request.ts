import { z } from "zod";

import { costCurrencySchema } from "@/domains/pilot/receiving/cost";

import { hourSchema, UUID, versionSchema, type SaveVenueSettingsResult } from "./contract";
import { TIME_ZONE_NAME } from "./time-zone-name";

/**
 * What an owner sends (migration 0179). A time zone is only checked for shape here. Whether the place exists is the
 * database's answer alone, so a zone it already stores never blocks a change to something else.
 */
export const venueSettingsValuesSchema = z.object({
  timeZone: z.string().max(64).regex(TIME_ZONE_NAME).nullable(),
  dayStartHour: hourSchema,
  currency: costCurrencySchema.nullable(),
}).strict();
export type VenueSettingsValues = z.infer<typeof venueSettingsValuesSchema>;

export const saveVenueSettingsRequestSchema = z.object({
  requestKey: UUID, businessId: UUID, venueId: UUID,
  /** The version the person was looking at: 0 when nothing had been saved. */
  expectedVersion: versionSchema,
  settings: venueSettingsValuesSchema,
}).strict();
export type SaveVenueSettingsRequest = z.infer<typeof saveVenueSettingsRequestSchema>;
/** What the page sends: a save, and the account whose page it is. That account can only stop the save, never choose whose it is. */
export const saveVenueSettingsBodySchema = saveVenueSettingsRequestSchema.extend({ accountId: UUID }).strict();

type Scope = { businessId: string; venueId: string };
export function sameScope(one: Scope, other: Scope): boolean {
  return one.businessId.toLowerCase() === other.businessId.toLowerCase() && one.venueId.toLowerCase() === other.venueId.toLowerCase();
}

const sameValues = (one: VenueSettingsValues, other: VenueSettingsValues) =>
  one.timeZone === other.timeZone && one.dayStartHour === other.dayStartHour && one.currency === other.currency;

/**
 * Whether an answer proves that this save was made: the same venue, the same three values, and the one version it can
 * lead to. With `base`, the values stored at the version it was made from, "unchanged" is only believed when it asked for
 * those same values, and "saved" only when it did not. Any other answer leaves the outcome unknown.
 */
export function matchesSave(request: SaveVenueSettingsRequest, result: SaveVenueSettingsResult, base?: VenueSettingsValues): boolean {
  const { settings, expectedVersion } = request;
  return sameScope(request, result)
    && sameValues(result, settings)
    && (base === undefined || sameValues(base, settings) === (result.outcome === "unchanged"))
    && result.settingsVersion === expectedVersion + (result.outcome === "saved" ? 1 : 0);
}
