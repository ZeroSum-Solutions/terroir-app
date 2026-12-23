import type { CostCurrency } from "@/domains/pilot/receiving/cost";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { timeZoneLabel } from "@/domains/pilot/venue-settings/time-zones";

/** The words on the venue settings screen. "Not set" is always said, never left blank or filled in. */
export const NOT_SET = "Not set";
export const CURRENCY_NAMES: Record<CostCurrency, string> = {
  USD: "US dollar (USD)", EUR: "Euro (EUR)", GBP: "British pound (GBP)", CAD: "Canadian dollar (CAD)",
  AUD: "Australian dollar (AUD)", JPY: "Japanese yen (JPY)", KWD: "Kuwaiti dinar (KWD)",
};
/**
 * The settings on the form. The hour the business day starts is stored too, but nothing uses it yet, and a setting that
 * does nothing is not offered: a save sends back the stored hour unchanged. Add it here with its first reader.
 */
export const FIELDS = ["timeZone", "currency"] as const satisfies readonly (keyof VenueSettingsValues)[];
export type Field = (typeof FIELDS)[number];
export const FIELD_NAMES: Record<Field, string> = { timeZone: "Time zone", currency: "Currency" };

export function valueWords(field: Field, values: VenueSettingsValues): string {
  if (field === "timeZone") return values.timeZone === null ? NOT_SET : timeZoneLabel(values.timeZone);
  return values.currency === null ? NOT_SET : CURRENCY_NAMES[values.currency];
}

export function valuesOf(settings: VenueSettingsValues): VenueSettingsValues {
  return { timeZone: settings.timeZone, dayStartHour: settings.dayStartHour, currency: settings.currency };
}
export function changedFields(from: VenueSettingsValues, to: VenueSettingsValues): Field[] {
  return FIELDS.filter((field) => from[field] !== to[field]);
}
/** Only what a person changed, to carry over onto newer stored settings. The rest follows what is stored. */
export function ownChanges(from: VenueSettingsValues, to: VenueSettingsValues): Partial<VenueSettingsValues> {
  return Object.fromEntries(changedFields(from, to).map((field) => [field, to[field]]));
}

/** "USD", "USD and EUR", "USD, EUR and GBP". */
export function listWords(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
