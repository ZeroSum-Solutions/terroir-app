import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmWord } from "./confirm-word";
import { fromLocalInput, LOCAL_INPUT_MAX, localTimeProblem, readInstant, readLocalInput, repeatedHour, shownLocalInput, toLocalInput } from "./local-datetime";

// Test files run in their own process, so this zone does not leak into other suites.
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = "America/New_York"; });
afterAll(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });

describe("local date and time field", () => {
  it("submits the right instant on both sides of a clock change", () => {
    expect(new Date("2026-01-10T12:00:00Z").getTimezoneOffset()).not.toBe(new Date("2026-07-10T12:00:00Z").getTimezoneOffset());
    expect(fromLocalInput("2026-10-31T19:30")).toBe("2026-10-31T23:30:00.000Z");
    expect(fromLocalInput("2026-11-01T19:30")).toBe("2026-11-02T00:30:00.000Z");
    expect(fromLocalInput("2026-03-07T19:30")).toBe("2026-03-08T00:30:00.000Z");
    expect(fromLocalInput("2026-03-08T19:30")).toBe("2026-03-08T23:30:00.000Z");
  });
  it("shows a saved time with any offset as the same local moment", () => {
    expect(toLocalInput("2026-10-11T19:30:00+01:00")).toBe("2026-10-11T14:30");
    expect(toLocalInput("2026-10-11T18:30:00Z")).toBe("2026-10-11T14:30");
  });
  it("keeps the field filled while a year is typed, and shows nothing for an unreadable time", () => {
    for (const typed of ["0002-12-22T19:30", "0020-12-22T19:30", "0202-12-22T19:30", "2026-12-22T19:30"]) expect(toLocalInput(fromLocalInput(typed))).toBe(typed);
    expect(toLocalInput("last Tuesday")).toBe("");
    expect(toLocalInput("")).toBe("");
    expect(fromLocalInput("")).toBe("");
  });
  it("finds both moments of the hour that happens twice", () => {
    const hour = { before: "2026-11-01T05:30:00.000Z", after: "2026-11-01T06:30:00.000Z" };
    for (const value of ["2026-11-01T01:30", hour.before, hour.after]) expect(repeatedHour(value)).toEqual(hour);
    expect(localTimeProblem("2026-11-01T01:30")).toBe("repeated");
    for (const value of ["2026-11-01T00:59", "2026-11-01T02:00", "2026-03-08T03:30", "2026-07-01T01:30", ""]) expect(repeatedHour(value)).toBeNull();
    process.env.TZ = "Europe/London";
    try { expect(repeatedHour("2026-10-25T01:30")).toEqual({ before: "2026-10-25T00:30:00.000Z", after: "2026-10-25T01:30:00.000Z" }); expect(localTimeProblem("2026-03-29T01:30")).toBe("skipped"); }
    finally { process.env.TZ = "America/New_York"; }
  });
  it("finds the hour that never happened", () => {
    expect(localTimeProblem("2026-03-08T02:30")).toBe("skipped");
    for (const value of ["2026-03-08T01:59", "2026-03-08T03:00", "0002-12-22T19:30", "2026-03-08T07:30:00Z", ""]) expect(localTimeProblem(value)).toBeNull();
  });
  it("keeps a skipped or repeated time as typed until it is settled, then keeps the chosen side", () => {
    expect(readLocalInput("2026-03-08T02:30")).toBe("2026-03-08T02:30[America/New_York]"); expect(shownLocalInput("2026-03-08T02:30[America/New_York]")).toBe("2026-03-08T02:30");
    expect(readLocalInput("2026-11-01T01:30", "2026-11-01T18:00:00.000Z")).toBe("2026-11-01T01:30[America/New_York]");
    expect(readLocalInput("2026-11-01T01:45", "2026-11-01T06:30:00.000Z")).toBe("2026-11-01T06:45:00.000Z");
    expect(readLocalInput("2026-11-01T01:45", "2026-11-01T05:30:00.000Z")).toBe("2026-11-01T05:45:00.000Z");
    expect(readLocalInput("2026-10-31T19:30")).toBe("2026-10-31T23:30:00.000Z");
  });
  it("never reads an unsettled time in another time zone, and reads it again back in its own", () => {
    const twice = "2026-11-01T01:30[America/New_York]", never = "2026-03-08T02:30[America/New_York]";
    expect([twice, never].map(localTimeProblem)).toEqual(["repeated", "skipped"]);
    try {
      process.env.TZ = "Europe/London";
      for (const value of [twice, never]) { expect(localTimeProblem(value)).toBe("moved"); expect(readInstant(value)).toBeNaN(); expect(shownLocalInput(value)).toBe(""); }
      expect(readLocalInput("2026-11-01T01:30", twice)).toBe("2026-11-01T01:30:00.000Z");
      expect(readLocalInput("2026-10-25T01:30", twice)).toBe("2026-10-25T01:30[Europe/London]");
    } finally { process.env.TZ = "America/New_York"; }
    expect(shownLocalInput(twice)).toBe("2026-11-01T01:30"); expect(repeatedHour(twice)?.after).toBe("2026-11-01T06:30:00.000Z");
  });
  it("fits the longest time zone name in the 50 characters a saved draft may hold", () => {
    expect("2026-11-01T01:30[America/Argentina/ComodRivadavia]").toHaveLength(50);
  });
  it("does not move a day the calendar doesn't have, and limits the year to four digits", () => {
    for (const value of ["2026-02-30T12:00:00Z", "2026-02-29T12:00", "2026-04-31T12:00"]) { expect(readInstant(value)).toBeNaN(); expect(toLocalInput(value)).toBe(""); expect(fromLocalInput(value)).toBe(""); }
    expect(toLocalInput("2024-02-29T17:00:00Z")).toBe("2024-02-29T12:00"); expect(LOCAL_INPUT_MAX).toMatch(/^9999-/);
  });
});

it("accepts a confirmation word in any letter case", () => {
  expect(["record", "Record", "RECORD"].map(confirmWord)).toEqual(["RECORD", "RECORD", "RECORD"]);
  expect(confirmWord("recor")).not.toBe("RECORD");
});
