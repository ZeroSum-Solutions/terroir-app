import type { CostCurrency } from "@/domains/pilot/receiving/cost";
import type { VenueSettingsValues } from "@/domains/pilot/venue-settings/save-request";
import { timeZoneLabel } from "@/domains/pilot/venue-settings/time-zones";

/** The words on the venue settings screen. "Not set" is always said, never left blank or filled in. */
export const NOT_SET = "Not set";
export const CURRENCY_NAMES: Record<CostCurrency, string> = {
  USD: "US dollar (USD)", EUR: "Euro (EUR)", GBP: "British pound (GBP)", CAD: "Canadian dollar (CAD)",
  AUD: "Australian dollar (AUD)", JPY: "Japanese yen (JPY)", KWD: "Kuwaiti dinar (KWD)",
};
export const FIELD_NAMES: Record<keyof VenueSettingsValues, string> = {
  timeZone: "Time zone", dayStartHour: "Business day starts at", currency: "Currency",
};
export const FIELDS = ["timeZone", "dayStartHour", "currency"] as const satisfies readonly (keyof VenueSettingsValues)[];

/** 5 reads "5:00 AM" (or "05:00", as the reader's device writes it); midnight and noon are named. */
export function hourLabel(hour: number, locale?: string): string {
  const time = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(Date.UTC(2000, 0, 1, hour));
  return hour === 0 ? `${time} (midnight)` : hour === 12 ? `${time} (noon)` : time;
}

export function valueWords(field: keyof VenueSettingsValues, values: VenueSettingsValues, locale?: string): string {
  if (field === "timeZone") return values.timeZone === null ? NOT_SET : timeZoneLabel(values.timeZone);
  if (field === "dayStartHour") return values.dayStartHour === null ? NOT_SET : hourLabel(values.dayStartHour, locale);
  return values.currency === null ? NOT_SET : CURRENCY_NAMES[values.currency];
}

export function valuesOf(settings: VenueSettingsValues): VenueSettingsValues {
  return { timeZone: settings.timeZone, dayStartHour: settings.dayStartHour, currency: settings.currency };
}
export function changedFields(from: VenueSettingsValues, to: VenueSettingsValues): (keyof VenueSettingsValues)[] {
  return FIELDS.filter((field) => from[field] !== to[field]);
}

/** "USD", "USD and EUR", "USD, EUR and GBP". */
export function listWords(items: readonly string[]): string {
  return items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
