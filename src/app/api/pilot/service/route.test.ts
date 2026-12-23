import { beforeEach, describe, expect, it, vi } from "vitest";
import { bottle as openBottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalDisposalPayload, createDisposalCommand, previewDisposalCommand } from "@/domains/custody/write-off";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({ resolve: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/pilot/scope-context", () => ({ NO_STORE: { "Cache-Control": "no-store" },
  pilotJson: (message: string, status: number) => Response.json({ message }, { status }), resolvePilotScope: mocks.resolve }));
const request = (overrides: object = {}) => new Request(`http://localhost/api/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`, {
  method: "POST", body: JSON.stringify({ version: 1, actorUserId: id(90), scope,
    operationKey: id(20), action: "materialize", command: { version: 1, lotId: id(30) }, ...overrides }),
});
beforeEach(() => {
  vi.clearAllMocks(); mocks.resolve.mockResolvedValue({ kind: "resolved", actorUserId: id(90), actorId: scope.actorId,
    context: { businessId: scope.tenantId, venueId: scope.venueId, businessName: "A", venueName: "A" } });
  mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "physical_materialize", ...scope,
    operationKey: id(20), lotId: id(30), bottleIds: [id(31)], replayed: false }, error: null });
});
describe("authenticated physical service route", () => {
  it("passes only validated command and canonical tenant/venue into one authenticated RPC", async () => {
    const response = await POST(request()); expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pilot_materialize_bottles", {
      p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: id(20), p_command: { version: 1, lotId: id(30) } });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
  });
  it("refuses a changed auth actor or another tenant before RPC access", async () => {
    expect((await POST(request({ actorUserId: id(91) }))).status).toBe(403);
    expect((await POST(request({ scope: { ...scope, tenantId: id(99) } }))).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("rejects extra keys and count operations without expanding service route authority", async () => {
    expect((await POST(request({ grantAccess: true }))).status).toBe(400);
    expect((await POST(request({ action: "begin_count", command: { version: 1, bottleIds: [id(31)], lotIds: [] } }))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("does not report a mismatched receipt as a successful stock effect", async () => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "physical_materialize", ...scope,
      operationKey: id(99), lotId: id(30), bottleIds: [id(31)], replayed: false }, error: null });
    const response = await POST(request()); expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("PHYSICAL_RECEIPT_MISMATCH");
  });
  it("returns authenticated denials without calling RPC and maps stale refusal to conflict status", async () => {
    mocks.resolve.mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await POST(request())).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "PHYSICAL_STALE_STATE" } });
    const response = await POST(request()); expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PHYSICAL_STALE_STATE");
  });
  // pilot_materialize_bottles replays a used operation key before it looks at the delivery, and the refusal rolls the
  // call back, so a setup recorded earlier is never answered like this (supabase/tests/0154_physical_stock.sql).
  it("answers a delivery that can't be set up as a refusal, not as an outage", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "PHYSICAL_LOT_UNAVAILABLE" } });
    const response = await POST(request()); expect(response.status).toBe(409);
    expect((await response.json()).code).toBe("PHYSICAL_LOT_UNAVAILABLE");
  });
  it.each([
    ["another database error", { code: "40P01", message: "deadlock detected" }],
    ["the same words under another code", { code: "P0001", message: "PHYSICAL_LOT_UNAVAILABLE" }],
    ["the same words with no code", { message: "PHYSICAL_LOT_UNAVAILABLE" }],
    ["a longer message that starts with them", { code: "22023", message: "PHYSICAL_LOT_UNAVAILABLE: retry" }],
    ["a longer message that ends with them", { code: "22023", message: "detail: PHYSICAL_LOT_UNAVAILABLE" }],
  ])("keeps %s unanswered", async (_, error) => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error });
    const response = await POST(request()); expect(response.status).toBe(503);
    expect((await response.json()).code).toBe("PHYSICAL_UNAVAILABLE");
  });
});
describe("write-offs and whole-bottle sales", () => {
  const sealed = { ...openBottle, status: "sealed" as const, remainingMl: 750, stateVersion: 1 };
  const inputs = { write_off: { operationKey: id(20), kind: "write_off", reason: "broken", note: null }, sell_bottle: { operationKey: id(20), kind: "sell_bottle" },
    undo: { operationKey: id(20), kind: "undo", reversalOfOperationKey: id(21), restoreMl: 750, restoreStatus: "sealed", confirmsSameBottlePresent: true } };
  const command = (kind: keyof typeof inputs) => createDisposalCommand(kind === "undo" ? { ...sealed, status: "closed", remainingMl: 0 } : sealed, scope, inputs[kind]);
  const send = (kind: keyof typeof inputs, overrides: object = {}) => POST(request({ action: "write_off", command: command(kind), ...overrides }));

  it.each(["write_off", "sell_bottle"] as const)("passes a %s into one ledger call", async kind => {
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "bottle_disposal", ...scope, operationKey: id(20), canonicalPayload: canonicalDisposalPayload(command(kind)),
      eventId: id(40), postState: previewDisposalCommand(command(kind), sealed, scope), replayed: false }, error: null });
    expect((await send(kind)).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pilot_commit_write_off", { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: id(20), p_command: command(kind) });
  });
  it("refuses the undo of one, and a comp, before the ledger", async () => {
    expect((await send("undo")).status).toBe(400);
    const comp = { version: 1, operationKey: id(20), ...scope, bottleId: sealed.bottleId, pourEventId: id(41), amountMl: 100, kind: "comp", reason: "guest", note: null };
    expect((await POST(request({ action: "comp", command: comp }))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("still accepts the undo of a pour from an open bottle", async () => {
    const undo = createServiceCommand(openBottle, scope, { operationKey: id(20), kind: "undo", reversalOfOperationKey: id(21), restoreMl: 100, confirmsSameBottlePresent: true });
    mocks.rpc.mockResolvedValue({ data: { version: 1, kind: "physical_service", ...scope, operationKey: id(20), canonicalPayload: canonicalServicePayload(undo),
      eventId: id(40), postState: previewServiceCommand(undo, openBottle, scope), replayed: false }, error: null });
    expect((await POST(request({ action: "service", command: undo }))).status).toBe(200); expect(mocks.rpc).toHaveBeenCalledOnce();
  });
  it("refuses another venue's entry before the ledger", async () => {
    const elsewhere = { ...scope, venueId: id(98) };
    expect((await send("write_off", { scope: elsewhere, command: { ...command("write_off"), venueId: id(98) } })).status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
  it("refuses a person without Service access, whether the venue or the ledger says so", async () => {
    mocks.resolve.mockResolvedValueOnce({ kind: "response", response: Response.json({ message: "denied" }, { status: 403 }) });
    expect((await send("write_off")).status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "PHYSICAL_PERMISSION_DENIED" } });
    expect((await send("sell_bottle")).status).toBe(403);
  });
});
