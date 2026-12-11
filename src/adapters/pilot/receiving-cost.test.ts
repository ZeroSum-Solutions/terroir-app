import { describe, expect, it } from "vitest";
import { canReceiveCost, commitPreparedCost, readCostRecord } from "./receiving-cost";
import { FAKE_ACTOR, FAKE_BUSINESS_A, FAKE_USER, FAKE_VENUE_A1, fakeScopeClient, fakeVenueGrant } from "@/test/fixtures/pilot-scope-client";
import type { ReceivingDb } from "./receiving-catalog";
const scope = { actorUserId: FAKE_USER, businessId: FAKE_BUSINESS_A, venueId: FAKE_VENUE_A1 };
const id = "10000000-0000-4000-8000-000000000010";
describe("C8 authenticated cost recovery adapter", () => {
  it("requires every capability on one covering grant", async () => {
    const split = fakeScopeClient({ grants: { data: [fakeVenueGrant({ enter_cost: true }), fakeVenueGrant({ view_cost: true })], error: null } });
    expect(await canReceiveCost(split as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(false);
    const both = fakeScopeClient({ grants: { data: [fakeVenueGrant({ enter_cost: true, view_cost: true })], error: null } });
    expect(await canReceiveCost(both as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(true);
  });
  it("never reads a raw cost table and sends exact prepared identity to the sole writer wrapper", async () => {
    const fake = fakeScopeClient({ rpc: { data: { version: 1, operation_id: id, operation_key: id, kind: "receive", receipt_id: id, reversed_receipt_id: null, event_ids: [id], committed_at: "2026-10-14T00:00:00Z" }, error: null } });
    const submission = { operationKey: id, approvalId: id, packageId: id, packageCount: 1, packageVolumeMl: 750, sourceRef: "test", expectedActorUserId: FAKE_USER, cost: { costMinor: "0", currency: "USD" as const, basis: "per_package" as const } };
    const result = await commitPreparedCost(fake as unknown as ReceivingDb, scope, { id, revision: 7 }, submission);
    expect(result.status).toBe("committed"); expect(fake.from).not.toHaveBeenCalled();
    expect(fake.rpcCalls).toEqual([{ name: "pilot_commit_prepared_receiving_cost", args: { p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: id, p_revision: 7, p_submission: submission } }]);
  });
  it("treats invisible records as absent, malformed/cross-scope private data as faults", async () => {
    const fake = fakeScopeClient(); expect(await readCostRecord(fake as unknown as ReceivingDb, scope, id)).toBeNull();
    expect(fake.rpcCalls[0].name).toBe("pilot_read_receiving_cost_draft");
    const invalid = fakeScopeClient({ rpc: { data: { amount: "private" }, error: null } });
    await expect(readCostRecord(invalid as unknown as ReceivingDb, scope, id)).rejects.toThrow("cost_record_unreadable");
  });
});
