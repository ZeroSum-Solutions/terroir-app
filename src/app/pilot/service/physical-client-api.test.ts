import { afterEach, describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import { createServiceCommand, canonicalServicePayload, previewServiceCommand } from "@/domains/custody/physical-command";
import { canonicalPhysicalRequest } from "@/domains/custody/physical-request";
import { loadStock, sendPhysicalRequest } from "./physical-client-api";

const operation = () => ({ version: 1 as const, actorUserId: id(90), scope, operationKey: id(20), action: "service" as const,
  command: createServiceCommand(bottle, scope, { kind: "pour", operationKey: id(20), amountMl: 125 }) });
const ack = () => { const request = operation(); return { actorUserId: request.actorUserId, scope, operationKey: request.operationKey,
  canonicalRequest: canonicalPhysicalRequest(request), receipt: { version: 1, kind: "physical_service", ...scope,
    operationKey: request.operationKey, eventId: id(21), replayed: true,
    canonicalPayload: canonicalServicePayload(request.command), postState: previewServiceCommand(request.command, bottle, scope) } }; };
afterEach(() => vi.unstubAllGlobals());
describe("physical operation HTTP boundary", () => {
  it("retries the exact byte-identical operation after an acknowledgement is lost", async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new Error("lost ack")).mockResolvedValueOnce(Response.json(ack()));
    vi.stubGlobal("fetch", fetcher);
    expect(await sendPhysicalRequest(operation())).toEqual({ kind: "uncertain" });
    expect((await sendPhysicalRequest(operation())).kind).toBe("confirmed");
    expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
    expect(fetcher.mock.calls[0][0]).toContain(`/api/pilot/service?businessId=${scope.tenantId}`);
  });
  it("keeps uncertainty for successful foreign or malformed acknowledgements", async () => {
    for (const response of [{ ...ack(), actorUserId: id(91) }, { ...ack(), scope: { ...scope, venueId: id(99) } },
      { ...ack(), receipt: { ...ack().receipt, postState: { ...bottle, remainingMl: 1 } } }, { ...ack(), canonicalRequest: "{}" }]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(response)));
      expect(await sendPhysicalRequest(operation())).toEqual({ kind: "uncertain" });
    }
  });
  it("separates deterministic stale/conflict refusals from permission/transport uncertainty", async () => {
    for (const [code, kind] of [["PHYSICAL_STALE_STATE", "stale"], ["PHYSICAL_OPERATION_CONFLICT", "conflict"], ["PHYSICAL_IDENTITY_MISMATCH","conflict"], ["arbitrary", "uncertain"]]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ code }, { status: 409 })));
      expect(await sendPhysicalRequest(operation())).toEqual(kind === "uncertain" ? { kind } : { kind, code });
    }
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ message: "denied" }, { status: 403 })));
    expect(await sendPhysicalRequest(operation())).toEqual({ kind: "uncertain" });
  });
  it("takes a 400 from this service as a refusal of the request, and any other 400 as no answer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ code: "PHYSICAL_COMMAND_INVALID", message: "Check the entry." }, { status: 400 })));
    expect(await sendPhysicalRequest(operation())).toEqual({ kind: "refused" });
    for (const body of ["<html>", "{}", "null"]) { vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 400 }))); expect(await sendPhysicalRequest(operation())).toEqual({ kind: "uncertain" }); }
  });
  it("never treats a 503 as a workspace, even when its body is a valid one", async () => {
    const workspace = { actorUserId: id(90), scope, context: { venueName: "A", businessName: "A" }, bottles: [], lots: [] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(workspace, { status: 503 })));
    expect(await loadStock({ businessId: scope.tenantId, venueId: scope.venueId })).toEqual({ kind: "unavailable" });
  });
  it("rejects stock from a different requested venue before rendering it", async () => {
    const workspace = { actorUserId: id(90), scope, context: { venueName: "A", businessName: "A" }, bottles: [], lots: [] };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(workspace)));
    expect(await loadStock({ businessId: scope.tenantId, venueId: id(99) })).toEqual({ kind: "unavailable" });
  });
});
it("runs the service caller guard immediately before fetch and requires literal synchronous true",async()=>{
 const events:string[]=[],fetcher=vi.fn(async()=>{events.push("fetch");return Response.json(ack());});vi.stubGlobal("fetch",fetcher);
 for(const guard of [()=>false,()=>{throw new Error("fresh scoped recovery refused");},(async()=>true) as unknown as ()=>boolean])expect(await sendPhysicalRequest(operation(),undefined,guard)).toEqual({kind:"blocked"});
 expect(fetcher).not.toHaveBeenCalled();expect(await sendPhysicalRequest(operation(),undefined,()=>{events.push("guard");return true;})).toMatchObject({kind:"confirmed"});expect(events).toEqual(["guard","fetch"]);
});
