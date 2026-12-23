import { describe, expect, it } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LossesRange } from "@/domains/custody/losses";
import { readPilotLosses } from "./losses-read";
import { fakeSupabase, type FakeResult } from "./test-doubles";

const range = { from: "2026-10-14T00:00:00Z", to: "2026-10-15T00:00:00Z" };
const reply = { version: 1, kind: "losses", tenantId: scope.tenantId, venueId: scope.venueId, from: "2026-10-14T00:00:00.000000Z", to: "2026-10-15T00:00:00.000000Z",
  entryCount: 2, totals: [{ kind: "write_off", reason: "corked", entries: 2, wholeBottles: 1, amountMl: 1150 }],
  entries: [{ eventId: id(100), bottleId: id(6), kind: "write_off", reason: "corked", note: null, occurredAt: "2026-10-14T12:00:00.000001Z", amountMl: 750, wholeBottle: true,
    identity: { wine_id: id(4), package_id: id(9), producer_name: "Synthetic Producer", wine_name: "Synthetic Syrah", vintage_kind: "year", vintage_year: 2020, volume_ml: 750, country_code: "FR" } }] };
const second = { ...reply.entries[0], eventId: id(101), occurredAt: "2026-10-14T11:00:00.000001Z", amountMl: 400, wholeBottle: false };
const read = (rpc: FakeResult, value: LossesRange = range) => {
  const fake = fakeSupabase({ rpc });
  return { calls: fake.calls, result: readPilotLosses(fake.client, id(90), scope, value) };
};
describe("losses read", () => {
  it("asks for this venue and period, and says when the list is shortened", async () => {
    const { calls, result } = read({ data: reply, error: null }, { ...range, limit: 1 });
    const losses = await result;
    expect(losses).toMatchObject({ actorUserId: id(90), scope, entryCount: 2, truncated: true, entries: [{ identity: { wineName: "Synthetic Syrah", packageId: id(9) } }] });
    expect(calls.rpc).toEqual([{ name: "pilot_read_losses", args: { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_from: range.from, p_to: range.to, p_limit: 1 } }]);
  });
  it("refuses a list shorter or longer than the limit explains", async () => {
    await expect(read({ data: reply, error: null }).result).rejects.toThrow("LOSSES_UNAVAILABLE");
    await expect(read({ data: { ...reply, entries: [reply.entries[0], second] }, error: null }).result).resolves.toMatchObject({ truncated: false });
    await expect(read({ data: { ...reply, entries: [reply.entries[0], second] }, error: null }, { ...range, limit: 1 }).result).rejects.toThrow("LOSSES_UNAVAILABLE");
  });
  it("refuses a bad range before any call", async () => {
    const { calls, result } = read({ data: reply, error: null }, { from: range.to, to: range.from });
    await expect(result).rejects.toThrow("LOSSES_RANGE_INVALID"); expect(calls.rpc).toEqual([]);
  });
  it("keeps known refusals and hides every other failure", async () => {
    for (const [message, code] of [["LOSSES_DENIED", "LOSSES_DENIED"], ["LOSSES_RANGE_INVALID", "LOSSES_RANGE_INVALID"], ["private detail", "LOSSES_UNAVAILABLE"]]) {
      await expect(read({ data: null, error: { code: "42501", message } }).result).rejects.toMatchObject({ code, message: code });
    }
  });
  it("refuses a reply for another venue, another period or with totals that do not add up", async () => {
    for (const change of [{ venueId: id(99) }, { to: "2026-10-16T00:00:00.000000Z" }, { entryCount: 5 }, { entries: [{}] }]) {
      await expect(read({ data: { ...reply, ...change }, error: null }).result).rejects.toThrow("LOSSES_UNAVAILABLE");
    }
  });
});
