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

type Scope = { businessId: string; venueId: string };
export function sameScope(one: Scope, other: Scope): boolean {
  return one.businessId.toLowerCase() === other.businessId.toLowerCase() && one.venueId.toLowerCase() === other.venueId.toLowerCase();
}

/**
 * Whether an answer proves that this save was made: the same venue, the same three values, and the one version it can
 * lead to. Any other answer leaves the outcome unknown.
 */
export function matchesSave(request: SaveVenueSettingsRequest, result: SaveVenueSettingsResult): boolean {
  const { settings, expectedVersion } = request;
  return sameScope(request, result)
    && result.timeZone === settings.timeZone && result.dayStartHour === settings.dayStartHour && result.currency === settings.currency
    && result.settingsVersion === expectedVersion + (result.outcome === "saved" ? 1 : 0);
}
