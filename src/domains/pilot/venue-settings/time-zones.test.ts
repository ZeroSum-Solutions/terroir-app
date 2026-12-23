import { afterEach, describe, expect, it, vi } from "vitest";

import { venueClock } from "@/domains/pilot/sales/source/local-time";

import { VENUE_TIME_ZONES } from "./time-zone-list";
import { deviceTimeZone, isVenueTimeZone, timeInZone, timeZoneLabel, venueTimeZones } from "./time-zones";

afterEach(() => vi.restoreAllMocks());
const deviceSetTo = (timeZone: string) => {
  const options = new Intl.DateTimeFormat("en-US").resolvedOptions();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({ ...options, timeZone });
};

describe("venue time zones", () => {
  it.each(["Europe/Paris", "America/New_York", "America/Argentina/Buenos_Aires", "America/Port-au-Prince", "Asia/Kolkata", "Europe/Kyiv"])("accepts %s", (zone) => {
    expect(isVenueTimeZone(zone)).toBe(true);
  });
  it.each(["UTC", "EST", "Etc/GMT+5", "+02:00", "europe/paris", "Europe/paris", "Mars/Olympus", "US/Eastern", "US/eastern", "Europe/kyiv", "Asia/kolkata", "SystemV/EST5", "Asia/Calcutta", " Europe/Paris", "posix/Europe/Paris", "", "Europe/", `Europe/${"P".repeat(70)}`])("refuses %j", (zone) => {
    expect(isVenueTimeZone(zone)).toBe(false);
  });
  it("offers each zone once under its current name, and every one works for reading sales times", () => {
    const zones = venueTimeZones();
    expect(zones.length).toBeGreaterThan(300);
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toEqual(expect.arrayContaining(["Asia/Kolkata", "Europe/Kyiv", "America/Nuuk"]));
    for (const old of ["Asia/Calcutta", "Europe/Kiev", "America/Godthab"]) expect(zones).not.toContain(old);
    expect(zones.filter((zone) => venueClock(zone) === null)).toEqual([]);
    expect(zones.filter((zone) => !isVenueTimeZone(zone))).toEqual([]);
  });
  it("offers the same list whatever this device knows", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["Europe/Paris", "America/Newly_Added"]);
    expect(venueTimeZones()).toEqual([...VENUE_TIME_ZONES].sort());
  });
  it("keeps a stored zone that this device does not list", () => {
    expect(venueTimeZones("Asia/Calcutta")).toContain("Asia/Calcutta");
  });
  it.each<[string, string | null]>([
    ["Europe/Paris", "Europe/Paris"], ["Europe/Kiev", "Europe/Kyiv"], ["Asia/Calcutta", "Asia/Kolkata"],
    ["UTC", null], ["Etc/GMT+5", null], ["America/Newly_Added", null],
  ])("a device set to %s suggests %s", (device, suggested) => {
    deviceSetTo(device);
    expect(deviceTimeZone()).toBe(suggested);
  });
  it("reads as a place, with the time there", () => {
    expect(timeZoneLabel("America/Argentina/Buenos_Aires")).toBe("Buenos Aires, Argentina, America");
    expect(timeInZone("Asia/Tokyo", new Date("2026-12-22T23:30:00Z"), "en-US")?.replace(/\s/g, " ")).toBe("Wednesday 8:30 AM");
    expect(timeInZone("Mars/Olympus", new Date())).toBeNull();
  });
});
