import { z } from "zod";

import { costCurrencySchema, type CostCurrency } from "@/domains/pilot/receiving/cost";
import { SETUP_REFUSALS } from "@/domains/setup/onboarding-contract";

import { isVenueTimeZone, TIME_ZONE_NAME } from "./time-zones";

/**
 * Venue settings contract (migration 0179): the venue's time zone, the hour its business day starts, and its currency.
 * Null means nobody has chosen the value. No reader may fill one in.
 */
const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const versionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const hourSchema = z.number().int().min(0).max(23).nullable();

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

// A stored zone is only checked for shape: the database knows it even if this device does not.
const stored = {
  businessId: UUID, venueId: UUID, settingsVersion: versionSchema,
  timeZone: z.string().max(64).regex(TIME_ZONE_NAME).nullable(), dayStartHour: hourSchema, currency: costCurrencySchema.nullable(),
};
export const venueSettingsSchema = z.object({
  version: z.literal(1), ...stored,
  updatedAt: z.string().datetime({ precision: 6 }).nullable(),
  canEdit: z.boolean(),
  /** Currencies of the prices and costs recorded at the venue. Owners only; null for everyone else. */
  recordedCurrencies: z.array(z.string().regex(/^[A-Z]{3}$/)).nullable(),
}).strict();
export type VenueSettings = z.infer<typeof venueSettingsSchema>;
/** The settings as the route answers them, with the verified account they were read for. */
export const venueSettingsViewSchema = venueSettingsSchema.extend({ accountId: UUID }).strict();
export type VenueSettingsView = z.infer<typeof venueSettingsViewSchema>;

export const saveVenueSettingsResultSchema = z.object({
  version: z.literal(1), kind: z.literal("venue_settings"), ...stored,
  outcome: z.enum(["saved", "unchanged"]), replayed: z.boolean(),
}).strict();
export type SaveVenueSettingsResult = z.infer<typeof saveVenueSettingsResultSchema>;

/** Every refusal the two functions raise, with the status and the plain message a route answers. */
export const VENUE_SETTINGS_REFUSALS = {
  SETUP_AUTH_REQUIRED: SETUP_REFUSALS.SETUP_AUTH_REQUIRED,
  SETUP_ACTOR_DISABLED: SETUP_REFUSALS.SETUP_ACTOR_DISABLED,
  SETUP_DENIED: SETUP_REFUSALS.SETUP_DENIED,
  SETUP_NOT_OWNER: { status: 403, message: "Only the restaurant's owner can change these settings." },
  SETUP_REQUEST_INVALID: SETUP_REFUSALS.SETUP_REQUEST_INVALID,
  SETUP_KEY_CONFLICT: SETUP_REFUSALS.SETUP_KEY_CONFLICT,
  VENUE_SETTINGS_DENIED: { status: 403, message: "You can't see this venue's settings. Ask the restaurant's owner for access." },
  VENUE_SETTINGS_STALE: { status: 409, message: "These settings changed after you opened them. Nothing you entered was saved." },
  VENUE_CURRENCY_IN_USE: { status: 409, message: "The currency can't change because prices or costs are already recorded in another one. Nothing was saved." },
} as const satisfies Record<string, { status: number; message: string }>;
export type VenueSettingsRefusalCode = keyof typeof VENUE_SETTINGS_REFUSALS;
export function isVenueSettingsRefusal(code: string): code is VenueSettingsRefusalCode {
  return Object.hasOwn(VENUE_SETTINGS_REFUSALS, code);
}

/**
 * The currencies an owner may choose now: the same rule as the database, so the screen can say why before a save.
 * Nothing recorded: any. Not set yet: one of those recorded. Set: only a currency that every recorded amount is in.
 */
export function currencyChoices(current: CostCurrency | null, recorded: readonly string[]): readonly CostCurrency[] {
  const all = costCurrencySchema.options;
  if (recorded.length === 0) return all;
  return all.filter((code) => code === current || (recorded.includes(code) && (current === null || recorded.length === 1)));
}
/** Whether the currency may go back to "not set". */
export function currencyCanBeCleared(current: CostCurrency | null, recorded: readonly string[]): boolean {
  return current === null || recorded.length === 0;
}
