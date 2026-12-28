import { describe, expect, it, vi } from "vitest";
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

describe("reading a kept cost entry while a grant is changing", () => {
  const busy = { data: null, error: { code: "40001", message: "SCOPE_GRANTS_RETRY_TRANSACTION" } };
  const answering = (...answers: unknown[]) => {
    const rpc = vi.fn(); answers.forEach((answer) => rpc.mockResolvedValueOnce(answer));
    return { rpc, client: { rpc } as unknown as ReceivingDb };
  };

  it("asks again and gives the answer", async () => {
    const { rpc, client } = answering(busy, busy, { data: null, error: null });
    expect(await readCostRecord(client, scope, null)).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(3);
  });

  it("gives up after four tries", async () => {
    const { rpc, client } = answering(busy, busy, busy, busy);
    await expect(readCostRecord(client, scope, null)).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it("doesn't repeat a refusal", async () => {
    const { rpc, client } = answering({ data: null, error: { code: "42501", message: "STOCK_PERMISSION_DENIED" } });
    await expect(readCostRecord(client, scope, null)).rejects.toThrow();
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe("receiving cost permission", () => {
  const permitted = fakeVenueGrant({ enter_cost: true, view_cost: true, can_receive: true });

  it.each(["can_receive", "enter_cost", "view_cost"])("denies an owner missing %s", async (flag) => {
    const row = { ...permitted, role_label: "owner", [flag]: false };
    const client = fakeScopeClient({ grants: { data: [row], error: null } });
    expect(await canReceiveCost(client as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(false);
    expect(client.from).toHaveBeenCalledWith("scope_grants");
    expect(client.rpcCalls).toEqual([]);
  });

  it("allows one business-wide grant without correction or catalog flags", async () => {
    // Cost pre-flight evaluates only the three required receiving flags.
    const row = { ...permitted, scope_kind: "business_all", venue_id: null, can_view_catalog: false };
    const client = fakeScopeClient({ grants: { data: [row], error: null } });
    expect(await canReceiveCost(client as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(true);
    const query = client.from.mock.results[0].value;
    expect(query.eq).toHaveBeenCalledWith("tenant_id", scope.businessId);
    expect(query.is).toHaveBeenCalledWith("revoked_at", null);
  });

  it.each([
    ["revoked", { revoked_at: "2026-01-01T00:00:00Z" }],
    ["different venue", { venue_id: "20000000-0000-0000-0000-000000000099" }],
    ["different business", { tenant_id: "10000000-0000-0000-0000-000000000099" }],
    ["personal", { scope_kind: "personal", venue_id: null }],
  ])("rejects a fully flagged grant outside scope (%s)", async (_, overrides) => {
    const client = fakeScopeClient({ grants: { data: [{ ...permitted, ...overrides }], error: null } });
    expect(await canReceiveCost(client as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(false);
  });

  it("does not borrow cost visibility from a business grant for a venue receive", async () => {
    const client = fakeScopeClient({ grants: { data: [
      { ...permitted, view_cost: false },
      { ...permitted, scope_kind: "business_all", venue_id: null, can_receive: false },
    ], error: null } });
    expect(await canReceiveCost(client as unknown as ReceivingDb, scope, FAKE_ACTOR)).toBe(false);
  });

  it("delegates draft visibility to the RPC and returns no record for a null result", async () => {
    // The draft reader does not run the pre-flight locally.
    const client = fakeScopeClient({ grants: { data: [fakeVenueGrant({ view_cost: false })], error: null } });
    expect(await readCostRecord(client as unknown as ReceivingDb, scope, id)).toBeNull();
    expect(client.from).not.toHaveBeenCalled();
    expect(client.rpcCalls).toEqual([{
      name: "pilot_read_receiving_cost_draft",
      args: { p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: id },
    }]);
  });
});
