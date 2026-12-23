import { describe,it,expect,vi,beforeEach } from "vitest";
import { ADVICE_BODY_BYTES,DISCOVER_NO_ACCESS_MESSAGE,DISCOVER_TOO_LARGE_MESSAGE,DiscoverAccessError,DiscoverTooLargeError } from "@/domains/pilot/advice/limits";
import { adviceRequestSchema } from "@/domains/pilot/advice/contract";
import { scope,candidate,request,assertion,receipt,id } from "@/domains/pilot/advice/fixtures.test-helper";
const mocks=vi.hoisted(()=>({context:vi.fn(),stock:vi.fn(),commit:vi.fn(),choose:vi.fn()}));
vi.mock("@/adapters/pilot/wine-advice-context",()=>({wineAdviceContext:mocks.context}));
vi.mock("@/adapters/pilot/wine-advice-read",()=>({readAdviceCandidates:mocks.stock}));
vi.mock("@/adapters/pilot/wine-advice-assert",()=>({commitWineAssertion:mocks.commit}));
vi.mock("@/adapters/pilot/wine-advice-provider",()=>({createWineAdviceProvider:()=>({choose:mocks.choose}),wineAdviceProviderConfigured:()=>false}));
import { GET } from "./route";import { POST as advice } from "./advice/route";import { POST as recheck } from "./recheck/route";import { POST as assert } from "./facts/route";
function req(body:unknown){return new Request("http://localhost/api/pilot/discovery?businessId="+scope.tenantId+"&venueId="+scope.venueId,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});}
beforeEach(()=>{vi.clearAllMocks();mocks.context.mockResolvedValue({kind:"resolved",client:{},scope,title:"Authorized venue",canAssertFacts:true});mocks.stock.mockResolvedValue([candidate]);mocks.commit.mockResolvedValue(receipt);mocks.choose.mockResolvedValue({status:"unavailable",reason:"missing_token",elapsedMs:0});});
describe("discovery route boundaries",()=>{
 it("denies before stock/provider/write access, and does not treat consent or persona as authority",async()=>{mocks.context.mockResolvedValue({kind:"response",response:Response.json({message:"Sign in"},{status:401})});for(const route of [GET,advice,recheck,assert])expect((await route(req(request))).status).toBe(401);expect(mocks.stock).not.toHaveBeenCalled();expect(mocks.choose).not.toHaveBeenCalled();expect(mocks.commit).not.toHaveBeenCalled();});
 it("requires fresh explicit consent and original actor/tenant before reading private advice context",async()=>{expect((await advice(req({...request,consent:false}))).status).toBe(400);expect((await advice(req({...request,scope:{...scope,actorUserId:id(88)}}))).status).toBe(403);expect(mocks.stock).not.toHaveBeenCalled();expect(mocks.choose).not.toHaveBeenCalled();const r=await advice(req(request));expect(r.status).toBe(200);expect(await r.json()).toMatchObject({status:"unavailable",reason:"missing_token",packageId:null,canonicalRequest:JSON.stringify(request),seller:"unavailable"});expect(mocks.choose).toHaveBeenCalledTimes(1);});
 it("rechecks current stock each action and never returns seller/payment URLs",async()=>{const first=await recheck(req({scope,packageId:candidate.packageId}));expect(await first.json()).toMatchObject({available:true,sealedPackages:candidate.sealedPackages,openBottles:candidate.openBottles,destination:`/pilot/service?businessId=${scope.tenantId}&venueId=${scope.venueId}`,seller:"unavailable"});mocks.stock.mockResolvedValue([]);const second=await recheck(req({scope,packageId:candidate.packageId}));expect(await second.json()).toMatchObject({available:false,sealedPackages:0,openBottles:0,destination:null});expect(mocks.stock).toHaveBeenLastCalledWith({},scope,candidate.packageId,{withFacts:false});expect(mocks.stock).toHaveBeenCalledTimes(2);});
 it("only grants can assert immutable facts, with server scope and exact request acknowledgement",async()=>{mocks.context.mockResolvedValue({kind:"resolved",client:{},scope,title:"Venue",canAssertFacts:false});expect((await assert(req(assertion))).status).toBe(403);expect(mocks.commit).not.toHaveBeenCalled();mocks.context.mockResolvedValue({kind:"resolved",client:{},scope,title:"Venue",canAssertFacts:true});expect((await assert(req({...assertion,command:{...assertion.command,consent:false}}))).status).toBe(400);expect((await assert(req({...assertion,scope:{...scope,actorId:scope.actorUserId}}))).status).toBe(403);const response=await assert(req(assertion));expect(await response.json()).toEqual({scope,canonicalRequest:JSON.stringify(assertion),receipt});expect(mocks.commit).toHaveBeenCalledWith({},assertion);});
 it("returns cost-free scoped workspace and bounds oversized request bodies",async()=>{const r=await GET(req({}));expect((await r.json()).candidates).toHaveLength(1);expect(r.headers.get("cache-control")).toBe("no-store");const huge=new Request("http://localhost/api/pilot/discovery",{method:"POST",body:"x".repeat(ADVICE_BODY_BYTES+1)});expect((await advice(huge)).status).toBe(413);for(const route of [assert,recheck])expect((await route(new Request("http://localhost/api/pilot/discovery",{method:"POST",body:"x".repeat(12001)}))).status).toBe(413);expect(mocks.choose).not.toHaveBeenCalled();});
 it("takes the longest advice request the contract allows",async()=>{
  // A control character takes the most room once a label is quoted inside JSON.
  const context=Array.from({length:8},(_,i)=>({packageId:id(20+i),assertionIds:Array.from({length:100},(_,n)=>id(1000+i*100+n)),labelBinding:JSON.stringify(["\u0001".repeat(1000),"\u0001".repeat(1000),"non_vintage",null,30000])}));
  const longest={...request,query:"\u0001".repeat(500),context};expect(adviceRequestSchema.safeParse(longest).success).toBe(true);
  expect(JSON.stringify(longest).length).toBeLessThan(ADVICE_BODY_BYTES);expect((await advice(req(longest))).status).toBe(200);
 });
 it("says in plain words that a stock list is too big, for every read of it",async()=>{
  mocks.stock.mockRejectedValue(new DiscoverTooLargeError());
  for(const response of [await GET(req({})),await advice(req(request)),await recheck(req({scope,packageId:candidate.packageId}))]){expect(response.status).toBe(413);expect((await response.json()).message).toBe(DISCOVER_TOO_LARGE_MESSAGE);}
  const named=await GET(req({}));expect(await named.json()).toEqual({message:DISCOVER_TOO_LARGE_MESSAGE,scope});expect(named.headers.get("cache-control")).toBe("no-store");expect(named.headers.get("vary")).toBe("Cookie");
 });
 it("refuses when access ended during a read, and never answers with an empty stock or a zero",async()=>{
  mocks.stock.mockRejectedValue(new DiscoverAccessError());
  for(const response of [await GET(req({})),await advice(req(request)),await recheck(req({scope,packageId:candidate.packageId}))]){expect(response.status).toBe(403);expect(await response.json()).toEqual({message:DISCOVER_NO_ACCESS_MESSAGE});}
  expect(mocks.choose).not.toHaveBeenCalled();
 });
});
