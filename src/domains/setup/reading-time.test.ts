import { afterEach, describe, expect, it, vi } from "vitest";

import { readingTime } from "./reading-time";

const now = new Date("2026-12-22T20:00:00Z");
const zone = process.env.TZ;
afterEach(() => {
  vi.restoreAllMocks();
  if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
});

describe("yesterday when the clock changes", () => {
  it.each([
    ["half an hour into the day after the clock went forward", "2025-03-10T07:30:00Z", "2025-03-09T20:00:00Z", "2025-03-08T20:00:00Z", "Mar 8, 12:00 PM"],
    ["late on the day the clock goes back", "2025-11-03T07:30:00Z", "2025-11-01T20:00:00Z", "2025-10-31T20:00:00Z", "Oct 31, 1:00 PM"],
  ])("is the day before on the calendar: %s", (_, at, dayBefore, twoDaysBefore, words) => {
    const read = (value: string) => readingTime(value, new Date(at), "en-US", "America/Los_Angeles");
    expect(read(dayBefore)).toMatch(/^Yesterday, /);
    expect(read(twoDaysBefore)).toBe(words);
  });
});

// What it answers is in ./wine-csv.test.ts. Each format takes time and memory to make, and a long list can be written anew at each key press.
describe("the formats behind readingTime", () => {
  it("are shared by all the times that are written in one go", () => {
    const Real = Intl.DateTimeFormat;
    const made = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (locale, options) { return new Real(locale, options); } as typeof Real);
    for (let hours = 0; hours < 20_000; hours += 100) readingTime(new Date(now.getTime() - hours * 3_600_000).toISOString(), now, "en-US", "UTC");
    expect(made).toHaveBeenCalledTimes(4);
  });

  it("are not shared between two languages or two time zones", () => {
    const at = "2026-03-04T18:42:00Z";
    expect([readingTime(at, now, "en-US", "UTC"), readingTime(at, now, "de-DE", "UTC"), readingTime(at, now, "en-US", "Asia/Tokyo")])
      .toEqual(["Mar 4, 6:42 PM", "4. März, 18:42", "Mar 5, 3:42 AM"]);
  });

  it("follow a device that changes its time zone while the page is open", async () => {
    const at = "2026-12-22T18:42:00Z";
    process.env.TZ = "America/Los_Angeles";
    expect(readingTime(at, now, "en-US")).toBe("Today, 10:42 AM");
    await Promise.resolve();
    process.env.TZ = "Pacific/Auckland";
    expect(readingTime(at, now, "en-US")).toBe("Today, 7:42 AM");
  });
});
