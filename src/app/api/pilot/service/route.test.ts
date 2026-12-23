import { beforeEach, describe, expect, it, vi } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { bottle } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { canonicalDisposalPayload, canonicalPourCompPayload, createDisposalCommand, createPourCompCommand, previewDisposalCommand } from "@/domains/custody/write-off";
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
  const sealed = { ...bottle, status: "sealed" as const, remainingMl: bottle.capturedCapacityMl };
  const pour = { eventId: id(21), bottleId: bottle.bottleId, kind: "pour" as const, before: bottle, after: { ...bottle, remainingMl: bottle.remainingMl - 100, stateVersion: bottle.stateVersion + 1 } };
  const disposals = [
    ["a write-off", bottle, createDisposalCommand(bottle, scope, { operationKey: id(20), kind: "write_off", reason: "corked", note: null })],
    ["a whole-bottle sale", sealed, createDisposalCommand(sealed, scope, { operationKey: id(20), kind: "sell_bottle" })],
    ["an undone write-off", { ...bottle, status: "closed" as const, remainingMl: 0 }, createDisposalCommand({ ...bottle, status: "closed", remainingMl: 0 }, scope,
      { operationKey: id(20), kind: "undo", reversalOfOperationKey: id(22), restoreMl: 400, restoreStatus: "open", confirmsSameBottlePresent: true })],
  ] as const;
  const comp = createPourCompCommand(pour, scope, { operationKey: id(20), reason: "guest", note: null });
  const cases = [
    ...disposals.map(([name, before, command]) => ({ name, action: "write_off", rpc: "pilot_commit_write_off", command, receipt: { version: 1, kind: "bottle_disposal", ...scope, operationKey: id(20),
      canonicalPayload: canonicalDisposalPayload(command), eventId: id(23), postState: previewDisposalCommand(command, before, scope), replayed: false } })),
    { name: "a mark", action: "comp", rpc: "pilot_commit_pour_comp", command: comp, receipt: { version: 1, kind: "pour_comp", ...scope, operationKey: id(20),
      canonicalPayload: canonicalPourCompPayload(comp), compId: id(23), pourEventId: id(21), stockEffect: "none", replayed: false } },
  ];
  it.each(cases)("sends $name to its own database function and answers with its receipt", async ({ action, command, rpc, receipt }) => {
    mocks.rpc.mockResolvedValue({ data: receipt, error: null }); const response = await POST(request({ action, command })); expect(response.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith(rpc, { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: id(20), p_command: command });
    const body = await response.json(); expect(body).toMatchObject({ actorUserId: id(90), scope, operationKey: id(20), receipt });
    expect(body.canonicalRequest).toBe(canonicalPhysicalRequest(physicalRequestSchema.parse({ version: 1, actorUserId: id(90), scope, operationKey: id(20), action, command })));
  });
  it.each(cases)("doesn't call $name recorded when the receipt is for something else", async ({ action, command, receipt }) => {
    for (const wrong of [{ operationKey: id(99) }, { venueId: id(99) }, { canonicalPayload: "[]" }, receipt.kind === "pour_comp" ? { pourEventId: id(99) } : { postState: { ...bottle, stateVersion: 99 } }]) {
      mocks.rpc.mockResolvedValue({ data: { ...receipt, ...wrong }, error: null }); const response = await POST(request({ action, command }));
      expect(response.status).toBe(503); expect((await response.json()).code).toBe("PHYSICAL_RECEIPT_MISMATCH");
    }
  });
  it.each([["write_off", "PHYSICAL_REVERSAL_INVALID"], ["write_off", "PHYSICAL_STALE_STATE"], ["comp", "POUR_COMP_EXISTS"], ["comp", "POUR_COMP_UNDONE"], ["comp", "POUR_COMP_UNAVAILABLE"]])("passes on why %s was refused: %s", async (action, code) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: code } }); const response = await POST(request({ action, command: action === "comp" ? comp : disposals[0][2] }));
    expect(response.status).toBe(409); expect((await response.json()).code).toBe(code);
  });
  it("says a delivery can't be set up as a refusal, so the entry isn't kept as one that may have been recorded", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "PHYSICAL_LOT_UNAVAILABLE" } }); const response = await POST(request());
    expect(response.status).toBe(409); expect((await response.json()).code).toBe("PHYSICAL_LOT_UNAVAILABLE");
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
});
