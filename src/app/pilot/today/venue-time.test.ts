import { describe, expect, it } from "vitest";

import { formatVenueTime, venueTimeInSentence } from "./venue-time";

const NOW = new Date("2026-12-22T23:30:00Z");
const opts = { locale: "en-US", timeZone: "UTC" };

describe("formatVenueTime", () => {
  it("reads today and yesterday as words with the time", () => {
    expect(formatVenueTime("2026-12-22T18:42:00Z", NOW, opts)).toBe("Today, 6:42 PM");
    expect(formatVenueTime("2026-12-21T11:05:00Z", NOW, opts)).toBe("Yesterday, 11:05 AM");
  });

  it("finds yesterday by the calendar when the clocks change", () => {
    const zone = { locale: "en-US", timeZone: "America/Los_Angeles" };
    const afterSpringForward = new Date("2026-03-09T07:30:00Z");
    expect(formatVenueTime("2026-03-08T20:00:00Z", afterSpringForward, zone)).toBe("Yesterday, 1:00 PM");
    expect(formatVenueTime("2026-03-08T06:00:00Z", afterSpringForward, zone)).toBe("Sat, Mar 7, 10:00 PM");
  });

  it("names the day this year and adds the year otherwise", () => {
    expect(formatVenueTime("2026-12-14T09:00:00Z", NOW, opts)).toBe("Mon, Dec 14, 9:00 AM");
    expect(formatVenueTime("2025-03-03T09:00:00Z", NOW, opts)).toBe("Mar 3, 2025, 9:00 AM");
  });

  it("follows the time zone it is given, not the machine's", () => {
    expect(formatVenueTime("2026-12-23T02:00:00Z", NOW, { locale: "en-US", timeZone: "America/New_York" })).toBe("Today, 9:00 PM");
  });

  it("never shows an unreadable value", () => {
    expect(formatVenueTime("not a date", NOW, opts)).toBeNull();
  });

  it("uses the device's zone when the venue has none set", () => {
    const at = "2026-12-22T18:42:00Z";
    expect(formatVenueTime(at, NOW, { locale: "en-US", timeZone: null })).toBe(formatVenueTime(at, NOW, { locale: "en-US" }));
  });

  it("shows nothing rather than another zone's time when the zone is unknown", () => {
    expect(formatVenueTime("2026-12-22T18:42:00Z", NOW, { timeZone: "Mars/Olympus" })).toBeNull();
  });
});

describe("venueTimeInSentence", () => {
  it("follows the venue's zone too", () => {
    expect(venueTimeInSentence("2026-12-23T02:00:00Z", NOW, { locale: "en-US", timeZone: "America/New_York" })).toBe("today, 9:00 PM");
    expect(venueTimeInSentence("2026-12-14T09:00:00Z", NOW, opts)).toBe("Mon, Dec 14, 9:00 AM");
  });
});
