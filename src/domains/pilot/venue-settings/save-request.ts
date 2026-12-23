import { z } from "zod";

import { costCurrencySchema } from "@/domains/pilot/receiving/cost";

import { hourSchema, UUID, versionSchema } from "./contract";
import { isVenueTimeZone } from "./time-zones";

/** What an owner sends (migration 0179). A time zone must be one this runtime knows; the database checks it again. */
export const venueSettingsValuesSchema = z.object({
  timeZone: z.string().refine(isVenueTimeZone).nullable(),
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
