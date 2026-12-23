import { describe, expect, it } from "vitest";
import { id, scope } from "./fixtures.test-helper";
import { lossesRangeSchema, lossesSchema } from "./losses";

const identity = { wineId: id(4), packageId: id(9), producerName: "Synthetic Producer", wineName: "Synthetic Syrah", vintageKind: "year", vintageYear: 2020, volumeMl: 750 };
const entry = (n: number, change: Record<string, unknown> = {}) => ({ eventId: id(100 + n), bottleId: id(6), kind: "write_off", reason: "broken", note: null,
  occurredAt: "2026-10-14T12:00:00.000001Z", amountMl: 750, wholeBottle: true, identity, ...change });
const losses = {
  version: 1, actorUserId: id(90), scope, from: "2026-10-14T00:00:00.000000Z", to: "2026-10-15T00:00:00.000000Z", entryCount: 3,
  totals: [{ kind: "comp", reason: "guest", entries: 1, wholeBottles: 0, amountMl: 150 }, { kind: "waste", reason: null, entries: 1, wholeBottles: 0, amountMl: 50 },
    { kind: "write_off", reason: "broken", entries: 1, wholeBottles: 1, amountMl: 750 }],
  entries: [entry(1), entry(2, { kind: "comp", reason: "guest", amountMl: 150, wholeBottle: false }), entry(3, { kind: "waste", reason: null, note: "oxidised", amountMl: 50, wholeBottle: false })],
  truncated: false,
};
describe("losses and comps for a period", () => {
  it("accepts totals that match their entries, an empty period and a shortened list", () => {
    expect(lossesSchema.parse(losses)).toEqual(losses);
    expect(lossesSchema.safeParse({ ...losses, entryCount: 0, totals: [], entries: [] }).success).toBe(true);
    expect(lossesSchema.safeParse({ ...losses, entries: [entry(1)], truncated: true }).success).toBe(true);
  });
  it("refuses totals, counts and kinds that do not fit", () => {
    for (const change of [{ entryCount: 4 }, { entries: [entry(1)] }, { truncated: true }, { totals: losses.totals.slice(1) },
      { totals: losses.totals.map((row) => ({ ...row, amountMl: row.amountMl + 1 })) }, { entries: [entry(1), entry(1), losses.entries[2]] },
      { entries: [entry(1, { reason: "guest" }), ...losses.entries.slice(1)] }, { entries: [entry(1, { occurredAt: "2026-10-16T12:00:00.000000Z" }), ...losses.entries.slice(1)] },
      { entries: [entry(1, { amountMl: 900 })], truncated: true },
      { entries: [entry(1, { amountMl: 700 }), ...losses.entries.slice(1)], totals: losses.totals.map(row => row.kind === "write_off" ? { ...row, amountMl: 700 } : row) },
      { totals: losses.totals.map(row => ({ ...row, wholeBottles: 2 })) }]) {
      expect(lossesSchema.safeParse({ ...losses, ...change }).success, JSON.stringify(change).slice(0, 80)).toBe(false);
    }
  });
  it("refuses a shortened list whose missing entries could not exist", async () => {
    const group = (entries: number, wholeBottles: number, amountMl: number) => lossesSchema.safeParse({ ...losses, truncated: true, entryCount: entries, entries: [entry(1)], totals: [{ kind: "write_off", reason: "broken", entries, wholeBottles, amountMl }] }).success;
    expect(group(3, 2, 1600)).toBe(true); expect(group(3, 2, 751)).toBe(false); expect(group(3, 4, 3000)).toBe(false); expect(group(3, 0, 1600)).toBe(false);
    // The group shown in full must match exactly even though others are cut.
    const totals = [{ kind: "write_off", reason: "broken", entries: 1, wholeBottles: 1, amountMl: 751 }, { kind: "comp", reason: "guest", entries: 1, wholeBottles: 0, amountMl: 5 }];
    expect(lossesSchema.safeParse({ ...losses, truncated: true, entryCount: 2, entries: [entry(1)], totals }).success).toBe(false);
    // Each missing entry holds at most the largest bottle there can be, and no listed one more than its own bottle.
    expect(group(2, 1, 750 + 2_147_483_647)).toBe(true); expect(group(2, 1, 750 + 2_147_483_648)).toBe(false);
    const part = entry(1, { amountMl: 751, wholeBottle: false });
    expect(lossesSchema.safeParse({ ...losses, entryCount: 1, entries: [part], totals: [{ kind: "write_off", reason: "broken", entries: 1, wholeBottles: 0, amountMl: 751 }] }).success).toBe(false);
  });
  it("refuses more than bottles can hold, also for a reason with no listed entry", () => {
    const most = 2_147_483_647, other = (entries: number, amountMl: number) => lossesSchema.safeParse({ ...losses, truncated: true, entryCount: 1 + entries, entries: [entry(1)],
      totals: [{ kind: "write_off", reason: "broken", entries: 1, wholeBottles: 1, amountMl: 750 }, { kind: "comp", reason: "guest", entries, wholeBottles: 0, amountMl }] }).success;
    expect(other(2, 2 * most)).toBe(true); expect(other(2, 2 * most + 1)).toBe(false);
  });
  it("leaves out an entry at the exact end of the period, to the microsecond", () => {
    const at = (occurredAt: string) => lossesSchema.safeParse({ ...losses, entries: [entry(1, { occurredAt }), ...losses.entries.slice(1)] }).success;
    expect(at("2026-10-14T00:00:00.000000Z")).toBe(true);
    expect(at("2026-10-13T23:59:59.999999Z")).toBe(false);
    expect(at("2026-10-14T23:59:59.999999Z")).toBe(true);
    expect(at("2026-10-15T00:00:00.000000Z")).toBe(false);
  });
  it("compares the ends of a range to the microsecond, as the database does", () => {
    const ok = (from: string, to: string) => lossesRangeSchema.safeParse({ from, to }).success;
    expect(ok("2026-01-01T00:00:00.000100Z", "2026-01-01T00:00:00.000900Z")).toBe(true);
    expect(ok("2026-01-01T00:00:00Z", "2027-02-05T00:00:00Z")).toBe(true);
    expect(ok("2026-01-01T00:00:00Z", "2027-02-05T00:00:00.000500Z")).toBe(false);
    expect(ok("2026-01-01T00:00:00.1234567Z", "2026-01-02T00:00:00Z")).toBe(false);
  });
  it("takes a forward range of at most 400 days", () => {
    const from = "2026-01-01T00:00:00Z";
    expect(lossesRangeSchema.parse({ from, to: "2026-02-01T00:00:00-05:00" }).limit).toBe(200);
    for (const range of [{ from, to: from }, { from, to: "2025-01-01T00:00:00Z" }, { from, to: "2028-01-01T00:00:00Z" }, { from, to: "tomorrow" },
      { from, to: "2026-02-01T00:00:00Z", limit: 501 }]) expect(lossesRangeSchema.safeParse(range).success).toBe(false);
  });
});
