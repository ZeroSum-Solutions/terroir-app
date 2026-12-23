import { describe, expect, it } from "vitest";

import { venueClock } from "@/domains/pilot/sales/source/local-time";

import { deviceTimeZone, isVenueTimeZone, timeInZone, timeZoneLabel, venueTimeZones } from "./time-zones";

describe("venue time zones", () => {
  it.each(["Europe/Paris", "America/New_York", "America/Argentina/Buenos_Aires", "America/Port-au-Prince", "Asia/Kolkata", "Europe/Kyiv"])("accepts %s", (zone) => {
    expect(isVenueTimeZone(zone)).toBe(true);
  });
  it.each(["UTC", "EST", "Etc/GMT+5", "+02:00", "europe/paris", "Europe/paris", "Mars/Olympus", " Europe/Paris", "posix/Europe/Paris", "", "Europe/", `Europe/${"P".repeat(70)}`])("refuses %j", (zone) => {
    expect(isVenueTimeZone(zone)).toBe(false);
  });
  it("offers each zone once under its current name, and every one works for reading sales times", () => {
    const zones = venueTimeZones();
    expect(zones.length).toBeGreaterThan(300);
    expect(new Set(zones).size).toBe(zones.length);
    expect(zones).toEqual(expect.arrayContaining(["Asia/Kolkata", "Europe/Kyiv", "America/Nuuk"]));
    for (const old of ["Asia/Calcutta", "Europe/Kiev", "America/Godthab"]) expect(zones).not.toContain(old);
    expect(zones.filter((zone) => venueClock(zone) === null)).toEqual([]);
  });
  it("keeps a stored zone that this device does not list", () => {
    expect(venueTimeZones("Asia/Calcutta")).toContain("Asia/Calcutta");
  });
  it("suggests the device's zone only when it names a place", () => {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(deviceTimeZone() === null).toBe(!zone.includes("/") || zone.startsWith("Etc/"));
  });
  it("reads as a place, with the time there", () => {
    expect(timeZoneLabel("America/Argentina/Buenos_Aires")).toBe("Buenos Aires, Argentina, America");
    expect(timeInZone("Asia/Tokyo", new Date("2026-12-22T23:30:00Z"), "en-US")?.replace(/\s/g, " ")).toBe("Wednesday 8:30 AM");
    expect(timeInZone("Mars/Olympus", new Date())).toBeNull();
  });
});
