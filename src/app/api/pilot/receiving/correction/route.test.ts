import { beforeEach, describe, expect, it, vi } from "vitest";
import { COUNTED_DELIVERY_WORDS } from "@/domains/agents/counted-delivery-words";
import { POST } from "./route";
import { ACTOR, BUSINESS, VENUE, RECEIPT, OPERATION_KEY, PACKAGE, APPROVAL, fakeSupabase, rpcResult, catalogRow } from "@/adapters/pilot/test-doubles";
const mocks = vi.hoisted(() => ({ create: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.create }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" }, pilotJson: (message: string, status: number) => Response.json({ message }, { status }), resolvePilotScope: mocks.resolve }));
const actorUserId = "50000000-0000-0000-0000-000000000009";
const command = { mode: "reverse", operationKey: OPERATION_KEY, expectedActorUserId: actorUserId, receiptId: RECEIPT, reason: "Wrong quantity", sourceRef: "COR-1" };
const request = (value: unknown = command) => new Request(`http://localhost/api/pilot/receiving/correction?businessId=${BUSINESS}&venueId=${VENUE}`, { method: "POST", body: JSON.stringify(value) });
const grant = { tenant_id: BUSINESS, scope_kind: "venue", venue_id: VENUE, revoked_at: null, can_receive: true, can_correct: true, enter_cost: false, view_cost: false };
beforeEach(() => { vi.clearAllMocks(); mocks.resolve.mockResolvedValue({ kind: "resolved", actorUserId, actorId: ACTOR, context: { businessId: BUSINESS, venueId: VENUE } }); });
describe("authenticated append-only receipt correction route", () => {
  it("uses actual ledger actor and unchanged v1 snake reverse command, preserving payload acknowledgement", async () => {
    const fake = fakeSupabase({ relations: { scope_grants: { data: [grant], error: null } }, rpc: { data: rpcResult({ kind: "reverse", receipt_id: null, reversed_receipt_id: RECEIPT }), error: null } }); mocks.create.mockResolvedValue(fake.client);
    const response = await POST(request()); expect(response.status).toBe(200); expect((await response.json()).canonicalSubmission).toBe(JSON.stringify(command));
    expect(fake.calls.rpc).toEqual([{ name: "pilot_commit_receipt", args: { p_business_id: BUSINESS, p_venue_id: VENUE, p_operation_key: OPERATION_KEY,
      p_command: { version: 1, kind: "reverse", source_ref: "COR-1", receipt_id: RECEIPT, reason: "Wrong quantity" } } }]);
  });
  it("requires correction rights and rejects retained actor drift before RPC", async () => {
    const fake = fakeSupabase({ relations: { scope_grants: { data: [{ ...grant, can_correct: false }], error: null } } }); mocks.create.mockResolvedValue(fake.client);
    expect((await POST(request())).status).toBe(403); expect((await POST(request({ ...command, expectedActorUserId: ACTOR }))).status).toBe(403); expect(fake.calls.rpc).toHaveLength(0);
  });
  it("denies consumed stock without success and refuses mismatched receipt acknowledgements", async () => {
    for (const rpc of [{ data: null, error: { code: "22023", message: "STOCK_REVERSAL_UNAVAILABLE" } }, { data: rpcResult({ kind: "reverse", receipt_id: null, reversed_receipt_id: PACKAGE }), error: null }]) {
      const fake = fakeSupabase({ relations: { scope_grants: { data: [grant], error: null } }, rpc }); mocks.create.mockResolvedValue(fake.client);
      const response = await POST(request()); expect(response.status).toBe(rpc.error ? 409 : 503);
      if (rpc.error) expect((await response.json()).message).toContain(COUNTED_DELIVERY_WORDS);
    }
  });
  it("requires receive+correct on one grant and sends atomic replacement rather than two writes", async () => {
    const value = { ...command, mode: "replace", replacement: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: 3, packageVolumeMl: 750 } };
    const fake = fakeSupabase({ relations: { scope_grants: { data: [grant], error: null }, pilot_v1_approved_catalog: { data: [catalogRow()], error: null } },
      rpc: { data: rpcResult({ kind: "replace", receipt_id: "b1000000-0000-0000-0000-000000000002", reversed_receipt_id: RECEIPT,
        event_ids: ["c1000000-0000-0000-0000-000000000001", "c1000000-0000-0000-0000-000000000002"] }), error: null } });
    mocks.create.mockResolvedValue(fake.client); expect((await POST(request(value))).status).toBe(200); expect(fake.calls.rpc).toHaveLength(1);
    expect(fake.calls.rpc[0].args).toMatchObject({ p_command: { kind: "replace", receipt_id: RECEIPT, package_count: "3", cost: null } });
    const split = fakeSupabase({ relations: { scope_grants: { data: [{ ...grant, can_receive: false }, { ...grant, can_correct: false }], error: null } } });
    mocks.create.mockResolvedValue(split.client); expect((await POST(request(value))).status).toBe(403); expect(split.calls.rpc).toHaveLength(0);
  });
  it("normalizes uppercase UUIDs so post-commit matchingCorrection succeeds for reverse and replace", async () => {
    const upperReverse = {
      ...command,
      operationKey: OPERATION_KEY.toUpperCase(),
      expectedActorUserId: actorUserId.toUpperCase(),
      receiptId: RECEIPT.toUpperCase(),
    };
    const fakeReverse = fakeSupabase({
      relations: { scope_grants: { data: [grant], error: null } },
      rpc: { data: rpcResult({ kind: "reverse", receipt_id: null, reversed_receipt_id: RECEIPT }), error: null },
    });
    mocks.create.mockResolvedValue(fakeReverse.client);
    const reverseRes = await POST(request(upperReverse));
    expect(reverseRes.status).toBe(200);
    expect((await reverseRes.json()).canonicalSubmission).toBe(JSON.stringify(command));

    const lowerReplace = {
      ...command,
      mode: "replace",
      replacement: { approvalId: APPROVAL, packageId: PACKAGE, packageCount: 3, packageVolumeMl: 750 },
    };
    const upperReplace = {
      ...upperReverse,
      mode: "replace",
      replacement: { approvalId: APPROVAL.toUpperCase(), packageId: PACKAGE.toUpperCase(), packageCount: 3, packageVolumeMl: 750 },
    };
    const fakeReplace = fakeSupabase({
      relations: { scope_grants: { data: [grant], error: null }, pilot_v1_approved_catalog: { data: [catalogRow()], error: null } },
      rpc: { data: rpcResult({ kind: "replace", receipt_id: "b1000000-0000-0000-0000-000000000002", reversed_receipt_id: RECEIPT,
        event_ids: ["c1000000-0000-0000-0000-000000000001", "c1000000-0000-0000-0000-000000000002"] }), error: null },
    });
    mocks.create.mockResolvedValue(fakeReplace.client);
    const replaceRes = await POST(request(upperReplace));
    expect(replaceRes.status).toBe(200);
    expect((await replaceRes.json()).canonicalSubmission).toBe(JSON.stringify(lowerReplace));
  });
});
