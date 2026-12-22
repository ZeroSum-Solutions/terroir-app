import { describe, expect, it } from "vitest";

import { formatVenueTime } from "./venue-time";

const NOW = new Date("2026-12-22T23:30:00Z");
const opts = { locale: "en-US", timeZone: "UTC" };

describe("formatVenueTime", () => {
  it("reads today and yesterday as words with the time", () => {
    expect(formatVenueTime("2026-12-22T18:42:00Z", NOW, opts)).toBe("Today, 6:42 PM");
    expect(formatVenueTime("2026-12-21T11:05:00Z", NOW, opts)).toBe("Yesterday, 11:05 AM");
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
});
