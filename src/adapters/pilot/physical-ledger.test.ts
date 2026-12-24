import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { canonicalDisposalPayload, canonicalPourCompPayload, createDisposalCommand, createPourCompCommand, previewDisposalCommand } from "@/domains/custody/write-off";
import { commitPhysicalRequest } from "./physical-ledger";
import { fakeSupabase } from "./test-doubles";

const key = id(80), base = { version: 1, actorUserId: id(70), scope, operationKey: key };
const disposal = createDisposalCommand(bottle, scope, { operationKey: key, kind: "write_off", reason: "corked", note: null });
const comp = createPourCompCommand({ eventId: id(100), bottleId: bottle.bottleId, kind: "pour", before: { ...bottle, remainingMl: 550 }, after: bottle }, scope,
  { operationKey: key, reason: "staff", note: null });
const cases = [
  { action: "write_off", command: disposal, rpc: "pilot_commit_write_off", receipt: { version: 1, kind: "bottle_disposal", ...scope, operationKey: key,
    canonicalPayload: canonicalDisposalPayload(disposal), eventId: id(90), postState: previewDisposalCommand(disposal, bottle, scope), replayed: false } },
  { action: "comp", command: comp, rpc: "pilot_commit_pour_comp", receipt: { version: 1, kind: "pour_comp", ...scope, operationKey: key,
    canonicalPayload: canonicalPourCompPayload(comp), compId: id(91), pourEventId: id(100), stockEffect: "none", replayed: false } },
];
describe.each(cases)("physical ledger: $action", ({ action, command, rpc, receipt }) => {
  it("sends the exact command to its own database function", async () => {
    const fake = fakeSupabase({ rpc: { data: receipt, error: null } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).resolves.toEqual(receipt);
    expect(fake.calls.rpc).toEqual([{ name: rpc, args: { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: key, p_command: command } }]);
  });
  it("refuses a receipt that is not for this command", async () => {
    const fake = fakeSupabase({ rpc: { data: { ...receipt, operationKey: id(99) }, error: null } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).rejects.toThrow("PHYSICAL_RECEIPT_MISMATCH");
  });
  it.each(["WRITE_OFF_UNAVAILABLE", "POUR_COMP_UNAVAILABLE", "POUR_COMP_UNDONE", "POUR_COMP_EXISTS", "POUR_COMP_LINKED", "PHYSICAL_STALE_STATE"])("names the refusal %s", async (message) => {
    const fake = fakeSupabase({ rpc: { data: null, error: { code: "22023", message } } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).rejects.toThrow(message);
  });
  it.each(["PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED"])("names the count refusal %s that the database raises as PT409", async (message) => {
    const fake = fakeSupabase({ rpc: { data: null, error: { code: "PT409", message } } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).rejects.toThrow(message);
  });
  it("names the count refusal PHYSICAL_COUNT_DELIVERY_REVERSED that the database raises as 22023", async () => {
    const fake = fakeSupabase({ rpc: { data: null, error: { code: "22023", message: "PHYSICAL_COUNT_DELIVERY_REVERSED" } } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).rejects.toThrow("PHYSICAL_COUNT_DELIVERY_REVERSED");
  });
  it.each(["PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_DELIVERY_REVERSED"])("does not take %s from another failure that only mentions it", async (name) => {
    const fake = fakeSupabase({ rpc: { data: null, error: { code: "XX000", message: `internal error while reading ${name} history` } } });
    await expect(commitPhysicalRequest(fake.client, { ...base, action, command })).rejects.toThrow("PHYSICAL_UNAVAILABLE");
  });
});
