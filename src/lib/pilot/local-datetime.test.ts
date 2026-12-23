import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { confirmWord } from "./confirm-word";
import { fromLocalInput, toLocalInput } from "./local-datetime";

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
});

it("accepts a confirmation word in any letter case", () => {
  expect(["record", "Record", "RECORD"].map(confirmWord)).toEqual(["RECORD", "RECORD", "RECORD"]);
  expect(confirmWord("recor")).not.toBe("RECORD");
});
