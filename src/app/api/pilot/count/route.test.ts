import {beforeEach,describe,it,expect,vi} from "vitest";
import {id,scope} from "@/domains/custody/fixtures.test-helper";
import {POST} from "./route";
const mocks=vi.hoisted(()=>({resolve:vi.fn(),rpc:vi.fn()}));
vi.mock("@/lib/supabase/server",()=>({createClient:async()=>({rpc:mocks.rpc})}));
vi.mock("@/lib/pilot/scope-context",()=>({NO_STORE:{"Cache-Control":"no-store"},pilotJson:(message:string,status:number)=>Response.json({message},{status}),resolvePilotScope:mocks.resolve}));
const body={version:1,actorUserId:id(90),scope,operationKey:id(82),action:"begin_count",command:{version:1,bottleIds:[],lotIds:[id(80)]}};
const request=()=>new Request(`http://localhost/api/pilot/count?businessId=${scope.tenantId}&venueId=${scope.venueId}`,{method:"POST",body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();mocks.resolve.mockResolvedValue({kind:"resolved",actorUserId:id(90),actorId:scope.actorId,context:{businessId:scope.tenantId,venueId:scope.venueId,businessName:"A",venueName:"A"}});});
describe("unprepared physical count transport rejection",()=>{
 it("maps only the exact named SQL22023 identity refusal to409 and leaves original operation identity unchanged",async()=>{mocks.rpc.mockResolvedValue({data:null,error:{code:"22023",message:"PHYSICAL_IDENTITY_MISMATCH"}});for(let retry=0;retry<2;retry++){const response=await POST(request());expect(response.status).toBe(409);expect(await response.json()).toMatchObject({code:"PHYSICAL_IDENTITY_MISMATCH"});expect(response.headers.get("Cache-Control")).toBe("no-store");}expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);expect(mocks.rpc).toHaveBeenCalledWith("pilot_begin_count",{p_tenant_id:scope.tenantId,p_venue_id:scope.venueId,p_operation_key:body.operationKey,p_command:body.command});});
 it("retains uncertainty for an unexpected SQLcode or embedded identity-error text",async()=>{for(const error of [{code:"08006",message:"PHYSICAL_IDENTITY_MISMATCH"},{code:"22023",message:"Unexpected PHYSICAL_IDENTITY_MISMATCH detail"}]){mocks.rpc.mockResolvedValue({data:null,error});const response=await POST(request());expect(response.status).toBe(503);expect(await response.json()).toMatchObject({code:"PHYSICAL_UNAVAILABLE"});}});
});

describe("C10 exact begin API boundary", () => {
 it("returns a complete exact acknowledgement with its original operation and scope", async () => {
  const selector = { version: 2, bottleIds: [], lotLocations: [{ lotId: id(80), custodyLocationId: id(81) }, { lotId: id(80), custodyLocationId: id(82) }] };
  const receipt = { version: 2, kind: "count_session", operationKey: body.operationKey, sessionId: id(83), cutoff: "2026-10-15T06:00:00Z", scope,
   bottles: [], lots: selector.lotLocations.map(pair => ({ ...pair, packageCount: 1, postingVersion: 1 })),
   display: { bottles: [], lots: selector.lotLocations.map(pair => ({ ...pair, locationLabel: "Same label", wineName: "Same wine" })) }, selector, replayed: false };
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
  const exact = { ...body, command: selector };
  const response = await POST(new Request("http://localhost/api/pilot/count", { method: "POST", body: JSON.stringify(exact) }));
  expect(response.status).toBe(200); expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ actorUserId: body.actorUserId, scope, operationKey: body.operationKey, receipt });
  expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("pilot_begin_count", { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: body.operationKey, p_command: selector });
 });
 it("forwards every exact lot/location pair and rejects a mismatched acknowledgement", async () => {
  const selector = { version: 2, bottleIds: [], lotLocations: [{ lotId: id(80), custodyLocationId: id(81) }, { lotId: id(80), custodyLocationId: id(82) }] };
  const exact = { ...body, command: selector };
  mocks.rpc.mockResolvedValue({ data: { version: 2, kind: "count_session", operationKey: body.operationKey, sessionId: id(83), cutoff: "2026-10-15T06:00:00Z", scope,
    bottles: [], lots: [{ lotId: id(80), custodyLocationId: id(81), packageCount: 1, postingVersion: 1 }], display: { bottles: [], lots: [] }, selector, replayed: false }, error: null });
  const response = await POST(new Request("http://localhost/api/pilot/count", { method: "POST", body: JSON.stringify(exact) }));
  expect(mocks.rpc).toHaveBeenCalledWith("pilot_begin_count", { p_tenant_id: scope.tenantId, p_venue_id: scope.venueId, p_operation_key: body.operationKey, p_command: selector });
  expect(response.status).toBe(503); expect(await response.json()).toMatchObject({ message: expect.any(String) });
 });
 it("rejects ambiguous v2 selectors and foreign envelopes before RPC", async () => {
  for (const selector of [{ version: 2, bottleIds: [], lotIds: [id(80)], lotLocations: [] },
    { version: 2, bottleIds: [], lotLocations: [{ lotId: id(80), custodyLocationId: id(81) }, { lotId: id(80), custodyLocationId: id(81) }] }]) {
   const response = await POST(new Request("http://localhost/api/pilot/count", { method: "POST", body: JSON.stringify({ ...body, command: selector }) }));
   expect(response.status).toBe(400);
  }
  const response = await POST(new Request("http://localhost/api/pilot/count", { method: "POST", body: JSON.stringify({ ...body, scope: { ...scope, venueId: id(999) } }) }));
  expect(response.status).toBe(403); expect(mocks.rpc).not.toHaveBeenCalled();
 });
});
