import { venueTime } from "@/domains/pilot/reconciliation/plain-words";

export { venueTime };

/** A time at the venue, naming UTC when that is the zone: venues keep no time zone yet, so a bare UTC time would read as local. */
export function namedVenueTime(iso: string, timeZone: string): string {
  const at = venueTime(iso, timeZone);
  if (at === null) return "Time not known";
  return timeZone === "UTC" ? `${at} UTC` : at;
}
