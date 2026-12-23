/**
 * Time zones a venue can be in: IANA region names such as "Europe/Paris". A fixed offset, an abbreviation or UTC is not
 * a place and would hide the clock changes, so none of them is accepted (the sales reader refuses them too).
 * The database checks the exact name again, against its own list (0179, setup_internal.known_time_zone).
 */
export const TIME_ZONE_NAME = /^(?!Etc\/)[A-Z][A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){1,2}$/;

/** Browsers and Node still list some places under an older spelling. People are shown, and store, the current one. */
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

/** A region name this runtime knows, in its exact spelling. */
export function isVenueTimeZone(name: string): boolean {
  if (name.length > 64 || !TIME_ZONE_NAME.test(name)) return false;
  try {
    // Intl ignores case; the stored name must not.
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: name }).resolvedOptions().timeZone;
    return resolved.toLowerCase() !== name.toLowerCase() || resolved === name;
  } catch {
    return false;
  }
}

/** Every zone to choose from, sorted, each once. A stored zone this device does not list is kept as a choice. */
export function venueTimeZones(stored: string | null = null): string[] {
  const names = new Set(Intl.supportedValuesOf("timeZone").map(currentName).filter(isVenueTimeZone));
  if (stored) names.add(stored);
  return [...names].sort();
}

/** The zone this device is set to, to suggest to a person. Null when it does not name a place. Never saved by itself. */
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
