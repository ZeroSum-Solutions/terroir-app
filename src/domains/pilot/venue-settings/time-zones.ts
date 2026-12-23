import { VENUE_TIME_ZONES } from "./time-zone-list";

/** Some devices still name their zone by an older spelling. People are shown, and store, the current one. */
const CURRENT_NAMES: Readonly<Record<string, string>> = {
  "Africa/Asmera": "Africa/Asmara",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Coral_Harbour": "America/Atikokan",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Godthab": "America/Nuuk",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Louisville": "America/Kentucky/Louisville",
  "America/Mendoza": "America/Argentina/Mendoza",
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "Europe/Kiev": "Europe/Kyiv",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "Pacific/Truk": "Pacific/Chuuk",
};
const currentName = (name: string) => (Object.hasOwn(CURRENT_NAMES, name) ? CURRENT_NAMES[name] : name);

/** A place on the list the app offers, in its exact spelling. */
export function isVenueTimeZone(name: string): boolean {
  return VENUE_TIME_ZONES.includes(name);
}

/** Every zone to choose from, sorted, each once. A stored zone that is not on the list is kept as a choice. */
export function venueTimeZones(stored: string | null = null): string[] {
  return [...new Set(stored ? [...VENUE_TIME_ZONES, stored] : VENUE_TIME_ZONES)].sort();
}

/** The zone this device is set to, to suggest to a person. Null when it is not on the list. Never saved by itself. */
export function deviceTimeZone(): string | null {
  const name = currentName(new Intl.DateTimeFormat().resolvedOptions().timeZone ?? "");
  return isVenueTimeZone(name) ? name : null;
}

/** "Europe/Paris" reads "Paris, Europe"; "America/Argentina/Buenos_Aires" reads "Buenos Aires, Argentina, America". */
export function timeZoneLabel(name: string): string {
  return name.replaceAll("_", " ").split("/").reverse().join(", ");
}

/** The time there now, so a person can check the choice against a clock on the wall. Null when it can't be read. */
export function timeInZone(name: string, now: Date, locale?: string): string | null {
  try {
    return new Intl.DateTimeFormat(locale, { timeZone: name, weekday: "long", hour: "numeric", minute: "2-digit" }).format(now);
  } catch {
    return null;
  }
}
