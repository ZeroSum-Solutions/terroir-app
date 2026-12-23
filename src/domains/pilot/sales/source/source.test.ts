import { describe, expect, it } from "vitest";
import { salesServingSchema, SalesSourceError, type SalesLine, type SalesPage, type SalesSource } from "./contract";
import { sourceLineId } from "./ids";
import { venueClock } from "./local-time";
import { profileColumns, salesFileProfileSchema } from "./profile";
import { readAllSales } from "./read-all";
import { quotedProfile, semicolonProfile } from "./sales-file.fixtures.test-helper";
import { expandServings } from "./servings";
import { readLocalTime, readOffsetTime, readPrice, readQuantity } from "./values";

const line: SalesLine = {
  sourceEventId: "9/1", idOrigin: "source", revision: "r1", itemKey: "w", itemKeyOrigin: "source", itemLabel: "Wine",
  quantity: 2, unit: "glass", status: "sale", occurredAt: "2026-05-01T19:30:00Z",
};

describe("servings", () => {
  it("turns two glasses into two lines and leaves a measure whole", () => {
    expect(expandServings([line]).map(({ sourceEventId, quantity }) => [sourceEventId, quantity])).toEqual([["9/1#1", 1], ["9/1#2", 1]]);
    expect(expandServings([{ ...line, unit: "ml", quantity: 150 }])).toMatchObject([{ sourceEventId: "9/1#1", quantity: 150, servingCount: 1 }]);
  });
  it("has a schema that refuses a serving that contradicts itself", () => {
    const [first, second] = expandServings([line]);
    const [measure] = expandServings([{ ...line, unit: "ml", quantity: 150 }]);
    for (const good of [first, second, measure]) expect(salesServingSchema.safeParse(good).success).toBe(true);
    for (const bad of [
      { ...first, servingNumber: 2 }, { ...first, sourceLineId: "9/2" }, { ...second, servingCount: 1 }, { ...first, quantity: 2 }, { ...measure, servingCount: 2 },
    ]) expect(salesServingSchema.safeParse(bad).success).toBe(false);
  });
  it("refuses a line that is already a serving, or a part of one", () => {
    expect(() => expandServings([{ ...line, sourceEventId: "9/1#1" }])).toThrow();
    expect(() => expandServings([{ ...line, quantity: 1.5 }])).toThrow();
  });
});

describe("source ids", () => {
  it("keep the parts of an id apart", () => {
    expect(new Set([sourceLineId("1/2", "3"), sourceLineId("1", "2/3"), sourceLineId("1%2F2", "3")]).size).toBe(3);
    expect(sourceLineId("a#1")).not.toContain("#");
  });
});

describe("column profiles", () => {
  it("survive being stored as JSON", () => {
    for (const profile of [quotedProfile, semicolonProfile]) expect(salesFileProfileSchema.parse(JSON.parse(JSON.stringify(profile)))).toEqual(profile);
    expect(profileColumns(semicolonProfile)).toEqual(["Artikel", "Menge", "Zeit", "Preis"]);
  });
  it("refuse revisions without line ids, one word with two meanings and an unknown currency", () => {
    expect(salesFileProfileSchema.safeParse({ ...semicolonProfile, revision: "Rev" }).success).toBe(false);
    expect(salesFileProfileSchema.safeParse({ ...quotedProfile, status: { kind: "column", column: "S", words: [{ text: "X", means: "sale" }, { text: " x", means: "void" }] } }).success).toBe(false);
    expect(salesFileProfileSchema.safeParse({ ...quotedProfile, unitPrice: { column: "Price", currency: "QQQ" } }).success).toBe(false);
  });
});

describe("values", () => {
  it.each([["2", ".", 2], ["2.00", ".", 2], ["2,0", ",", 2], ["1.5", ".", null], ["1,000", ".", null], ["1 2", ".", null], ["", ".", null], ["1e2", ".", null]] as const)("quantity %j with %j", (text, mark, amount) => {
    expect(readQuantity(text, mark)?.amount ?? null).toBe(amount);
  });
  it.each([
    ["$14", ".", "USD", 1400], ["14.5", ".", "USD", 1450], ["USD 14.50", ".", "USD", 1450], ["1 234,50 €", ",", "EUR", 123450], ["1.234,50", ",", "EUR", 123450],
    ["1500", ".", "JPY", 1500], ["1.234", ".", "KWD", 1234], ["14,50", ".", "USD", null], ["14.505", ".", "USD", null], ["€14", ".", "USD", null], ["1 4", ".", "USD", null], ["12,34.00", ".", "USD", null],
    // Typing slips that must never become a larger or smaller amount.
    ["1 234 50 €", ",", "EUR", null], ["$1 234 5", ".", "USD", null], ["9 500 5", ".", "USD", null], ["1$234.50", ".", "USD", null], ["1€234", ",", "EUR", null], ["1,€25", ",", "EUR", null], ["1 234 56", ".", "USD", null], ["1 234,567.00", ".", "USD", null], ["14. 50", ".", "USD", null], ["--14", ".", "USD", null], ["-$-14", ".", "USD", null], ["10000000.01", ".", "USD", null], ["9999999999999999999999999999999999999999", ".", "USD", null],
    ["1000000", ".", "VND", 1_000_000], ["10,000,000", ".", "USD", 1_000_000_000], ["CA$14.50", ".", "CAD", 1450], ["$14.50", ".", "CAD", 1450], ["14.50 CAD", ".", "CAD", 1450],
    ["1500 F CFA", ",", "XOF", 1500], ["1 234 567,50", ",", "EUR", 123456750], ["-$14", ".", "USD", 1400], ["$ -14", ".", "USD", 1400], ["\u2212 14", ".", "USD", 1400],
  ] as const)("price %j with %j in %s", (text, mark, currency, amount) => {
    expect(readPrice(text, mark, currency)?.amountMinor ?? null).toBe(amount);
  });
  it("needs AM or PM exactly when the file uses a 12-hour clock", () => {
    expect(readLocalTime("5/1/26", "12:00 am", "mdy", "12h")).toEqual({ year: 2026, month: 5, day: 1, hour: 0, minute: 0, second: 0 });
    expect(readLocalTime("1/5/2026", "12:15 PM", "dmy", "12h")).toMatchObject({ month: 5, day: 1, hour: 12 });
    expect(readLocalTime("2026-05-01", "7:30", "ymd", "12h")).toBeNull();
    expect(readLocalTime("2026-05-01", "7:30 PM", "ymd", "24h")).toBeNull();
    expect(readLocalTime("2026-05-01", "24:00", "ymd", "24h")).toBeNull();
  });
  it("reads a time that states its offset, and nothing less", () => {
    expect(readOffsetTime("2026-05-01T19:30:00.250-04:00")).toBe("2026-05-01T23:30:00Z");
    expect(readOffsetTime("2026-05-01 19:30Z")).toBe("2026-05-01T19:30:00Z");
    expect(readOffsetTime("2026-05-01T19:30:00")).toBeNull();
    expect(readOffsetTime("2026-02-30T19:30:00Z")).toBeNull();
  });
  it("takes only a time zone that names a place", () => {
    for (const zone of ["America/New_York", "America/Port-au-Prince", "US/Eastern", "Asia/Calcutta", "Asia/Kolkata", "Europe/Kiev"]) expect(venueClock(zone)).not.toBeNull();
    for (const zone of ["EST", "UTC", "GMT", "Etc/GMT+5", "etc/utc", "SystemV/EST5", "systemv/est5edt", "+02:00", "No/Where", undefined, null]) expect(venueClock(zone as string)).toBeNull();
  });
  it("handles a half-hour clock change and a day a zone skipped", () => {
    const at = (day: number, month: number, year: number, hour: number, minute: number) => ({ year, month, day, hour, minute, second: 0 });
    expect(venueClock("Australia/Lord_Howe")?.toUtc(at(5, 4, 2026, 1, 45))).toEqual({ kind: "ambiguous" });
    expect(venueClock("Australia/Lord_Howe")?.toUtc(at(4, 10, 2026, 2, 15))).toEqual({ kind: "missing" });
    expect(venueClock("Pacific/Apia")?.toUtc(at(30, 12, 2011, 12, 0))).toEqual({ kind: "missing" });
  });
});

describe("reading a whole period", () => {
  const period = { venueId: "10000000-0000-4000-8000-000000000001", from: "2026-05-01T00:00:00Z", to: "2026-05-02T00:00:00Z" };
  const pages = (...given: SalesPage[]): SalesSource => ({ listSales: async ({ cursor }) => given[cursor === null ? 0 : Number(cursor)] });
  const code = (source: SalesSource) => readAllSales(source, period).then(() => "read", (error: unknown) => (error instanceof SalesSourceError ? error.code : "other"));

  it("counts a repeated page once and keeps each revision", async () => {
    const later = { ...line, revision: "r2", revisionSequence: 2, quantity: 1 };
    expect(await readAllSales(pages({ lines: [line], nextCursor: "1" }, { lines: [line], nextCursor: "2" }, { lines: [later], nextCursor: null }), period)).toEqual([line, later]);
  });
  it("refuses a period that is not one, before it asks the source", async () => {
    let asked = 0;
    const source: SalesSource = { listSales: async () => { asked += 1; return { lines: [line], nextCursor: null }; } };
    for (const bad of [{ from: "x", to: "y" }, { from: period.to, to: period.from }]) await expect(readAllSales(source, { ...period, ...bad })).rejects.toMatchObject({ code: "invalid_request" });
    expect(asked).toBe(0);
  });
  it("takes nothing from a source that contradicts itself, strays, loops or sends something else", async () => {
    expect(await code(pages({ lines: [line, { ...line, quantity: 3 }], nextCursor: null }))).toBe("conflicting_line");
    expect(await code(pages({ lines: [{ ...line, occurredAt: period.to }], nextCursor: null }))).toBe("invalid_page");
    expect(await code(pages({ lines: [], nextCursor: "0" }))).toBe("invalid_cursor");
    expect(await code(pages({ lines: [{ ...line, server: "x" } as SalesLine], nextCursor: null }))).toBe("invalid_page");
    let next = 0;
    expect(await code({ listSales: async () => ({ lines: [], nextCursor: String(next += 1) }) })).toBe("too_many_pages");
  });
});
