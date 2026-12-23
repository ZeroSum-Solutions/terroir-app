import {createHash} from "node:crypto";
import {beforeEach,describe,it,expect,vi} from "vitest";
const mocks=vi.hoisted(()=>({context:vi.fn(),read:vi.fn(),commit:vi.fn()}));
vi.mock("@/adapters/pilot/physical-api",()=>({physicalContext:mocks.context}));
vi.mock("@/adapters/pilot/venue-places",()=>({readVenuePlaces:mocks.read,commitVenuePlace:mocks.commit}));
import {ReceiptMismatchError} from "@/adapters/pilot/receipt-mismatch";
import {GET,POST} from "./route";
import {user,scope,id,workspace,createRequest,receipt} from "@/domains/custody/venue-place.fixtures.test-helper";
const context={kind:"resolved",actorUserId:user,scope,client:{},context:{}};
beforeEach(()=>{vi.resetAllMocks();mocks.context.mockResolvedValue(context);mocks.read.mockResolvedValue(workspace);mocks.commit.mockResolvedValue(receipt());});
const get=()=>new Request("http://localhost/api/pilot/places");const post=(value:unknown=createRequest)=>new Request("http://localhost/api/pilot/places",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value)});
describe("exact venue places API",()=>{
 it("GET returns safe no-store hierarchy after final account/scope recheck without writer calls",async()=>{const result=await GET(get());expect(result.status).toBe(200);expect(await result.json()).toEqual(workspace);expect(result.headers.get("cache-control")).toContain("no-store");expect(mocks.context).toHaveBeenCalledTimes(2);expect(mocks.commit).not.toHaveBeenCalled();});
 it("refuses final foreign scope and revoked catalog visibility",async()=>{mocks.context.mockResolvedValueOnce(context).mockResolvedValueOnce({...context,scope:{...scope,venueId:id(99)}});expect((await GET(get())).status).toBe(403);mocks.read.mockRejectedValue(new Error("venue_places_denied"));expect((await GET(get())).status).toBe(403);expect(mocks.commit).not.toHaveBeenCalled();});
 it("POST binds original account/scope and exact receipt acknowledgement",async()=>{const result=await POST(post());expect(result.status).toBe(200);expect(await result.json()).toEqual({actorUserId:user,scope,canonicalRequest:JSON.stringify(createRequest),requestSha256:createHash("sha256").update(JSON.stringify(createRequest)).digest("hex"),receipt:receipt()});expect(mocks.commit).toHaveBeenCalledWith(context.client,createRequest);});
 it("refuses malformed, foreign and ordinary oversized bodies before any write",async()=>{for(const value of [{...createRequest,unexpected:"raw"},{...createRequest,command:{...createRequest.command,name:"\n"}}])expect((await POST(post(value))).status).toBe(400);expect((await POST(post({...createRequest,actorUserId:id(99)}))).status).toBe(403);expect((await POST(post({...createRequest,scope:{...scope,venueId:id(99)}}))).status).toBe(403);expect((await POST(post({large:"x".repeat(128*1024)}))).status).toBe(413);expect(mocks.commit).not.toHaveBeenCalled();});
 it.each([["venue_places_denied",403],["venue_places_rejected",409],["venue_places_uncertain",503]])("keeps explicit SQL outcome %s distinct",async(message,status)=>{mocks.commit.mockRejectedValue(new Error(message));expect((await POST(post())).status).toBe(status);});
 it("says a save is not confirmed when its receipt is for something else",async()=>{mocks.commit.mockRejectedValue(new ReceiptMismatchError("venue_places_uncertain"));const result=await POST(post());expect(result.status).toBe(503);expect(await result.text()).toContain("Placement confirmation is uncertain");});
});
