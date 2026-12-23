/** "Dec 22, 3:24 AM" at the venue. A time that can't be read is left out rather than shown raw. */
export function venueTime(iso: string, timeZone: string): string | null {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  const show = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } as const;
  try { return new Intl.DateTimeFormat("en-US", { ...show, timeZone }).format(at); } catch { return null; }
}

/** The same time, naming UTC when that is the zone: venues keep no time zone yet, so a bare UTC time would read as local. */
export function namedVenueTime(iso: string, timeZone: string): string {
  const at = venueTime(iso, timeZone);
  if (at === null) return "Time not known";
  return timeZone === "UTC" ? `${at} UTC` : at;
}
