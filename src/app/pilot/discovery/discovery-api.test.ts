import { describe,it,expect,vi,afterEach } from "vitest";
import { submitAssertion,recheckWine,requestAdvice,loadDiscovery,AccessEndedError,DiscoveryRefusedError } from "./discovery-api";
import { READ_TIMEOUT_MESSAGE } from "@/lib/pilot/read-fetch";
import { DISCOVER_CHANGED_MESSAGE,DISCOVER_TOO_LARGE_MESSAGE } from "@/domains/pilot/advice/limits";
import { assertion,receipt,scope,candidate,request,id } from "@/domains/pilot/advice/fixtures.test-helper";
afterEach(()=>vi.unstubAllGlobals());
describe("discovery client strict receipts and handoff",()=>{
 it("retains uncertainty for mismatched, denied and lost assertion responses",async()=>{for(const response of [Response.json({scope,canonicalRequest:"{}",receipt}),Response.json({scope:{...scope,actorUserId:id(99)},canonicalRequest:JSON.stringify(assertion),receipt})]){vi.stubGlobal("fetch",vi.fn().mockResolvedValue(response));expect(await submitAssertion(assertion)).toEqual({status:"uncertain"});}vi.stubGlobal("fetch",vi.fn().mockRejectedValue(new Error("lost")));expect(await submitAssertion(assertion)).toEqual({status:"uncertain"});vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({scope,canonicalRequest:JSON.stringify(assertion),receipt})));expect((await submitAssertion(assertion)).status).toBe("confirmed");});
 it.each([[401,"Sign in to see the wines in stock."],[403,"This account can't record wine facts here."]])("keeps a send answered with %i unanswered, and says that access ended",async(status,words)=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message:"x"},{status})));const outcome=await submitAssertion(assertion);
  expect(outcome.status).toBe("uncertain");const ended="ended" in outcome?outcome.ended:undefined;expect(ended).toBeInstanceOf(AccessEndedError);expect(ended?.message).toContain(words);
 });
 it("doesn't tell someone who just signed in that they have no access, or wait long for the words",async()=>{
  const sends=[()=>requestAdvice(request),()=>recheckWine(scope,candidate.packageId),async()=>{const o=await submitAssertion(assertion);if("ended" in o)throw o.ended;}];
  for(const send of sends){
   vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message:DISCOVER_CHANGED_MESSAGE},{status:403})));const e=await send().catch((e:Error)=>e) as Error;
   expect(e).toBeInstanceOf(AccessEndedError);expect(e.message).toBe("The sign-in or place changed. Try again to load stock for the account that is signed in now.");
  }
  vi.useFakeTimers();try{for(const send of sends){
   vi.stubGlobal("fetch",vi.fn(async()=>new Response(new ReadableStream({start(){}}),{status:403})));let ended:unknown=null;void send().catch(e=>{ended=e;});
   await vi.advanceTimersByTimeAsync(2000);expect(ended).toBeInstanceOf(AccessEndedError);
  }}finally{vi.useRealTimers();}
 });
 it("trusts a list that is too large only about the place that was asked for",async()=>{
  const query=`?businessId=${scope.tenantId}&venueId=${scope.venueId}`;const named=async(body:object)=>{vi.stubGlobal("fetch",vi.fn(async()=>Response.json(body,{status:413})));return(await loadDiscovery(query).catch(e=>e) as DiscoveryRefusedError).scope;};
  expect(await named({message:DISCOVER_TOO_LARGE_MESSAGE,scope})).toEqual(scope);
  for(const other of [{...scope,venueId:id(77)},{...scope,tenantId:id(77)},{...scope,venueId:null}])expect(await named({message:DISCOVER_TOO_LARGE_MESSAGE,scope:other})).toBeNull();
  expect(await named({message:"Operation is too large.",scope})).toBeNull();
 });
 it("rejects foreign scope, mismatched advice and any injected seller/navigation URL",async()=>{vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({scope,packageId:candidate.packageId,checkedAt:new Date().toISOString(),available:true,destination:"https://unverified-seller.invalid/pay",seller:"unavailable"})));await expect(recheckWine(scope,candidate.packageId)).rejects.toThrow();vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({scope,requestId:request.requestId,canonicalRequest:"{}",checkedAt:new Date().toISOString(),status:"unavailable",reason:"missing_token",packageId:null,confidence:null,candidatePackageIds:[],excluded:[],notes:[],supportingAssertionIds:[],seller:"unavailable"})));await expect(requestAdvice(request)).rejects.toThrow();});
 it("refuses advice candidates outside the exact shortlist even when the request echo matches",async()=>{
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({scope,requestId:request.requestId,canonicalRequest:JSON.stringify(request),checkedAt:new Date().toISOString(),status:"unavailable",reason:"missing_token",packageId:null,confidence:null,candidatePackageIds:[id(99)],excluded:[],notes:[],supportingAssertionIds:[],seller:"unavailable"})));
  await expect(requestAdvice(request)).rejects.toThrow("Advice response does not match this request.");
 });

 it("refuses an answer that names other wines or facts, or leaves out a wine that was sent",async()=>{
  const answer={scope,requestId:request.requestId,canonicalRequest:JSON.stringify(request),checkedAt:new Date().toISOString(),status:"manual_review",reason:"missing_evidence",packageId:null,confidence:null,candidatePackageIds:[],excluded:[{packageId:candidate.packageId,reason:"missing_evidence"}],notes:[],supportingAssertionIds:[],seller:"unavailable"};
  const chosen={...answer,status:"recommendation",reason:"provisional_thresholds",packageId:candidate.packageId,confidence:.9,candidatePackageIds:[candidate.packageId],excluded:[],supportingAssertionIds:[candidate.evidence[0].assertionId]};
  for(const good of [answer,chosen,{...answer,reason:"context_changed",excluded:[]}]){vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json(good)));expect(await requestAdvice(request)).toEqual(good);}
  for(const bad of [{...answer,excluded:[{packageId:id(99),reason:"missing_evidence"}]},{...chosen,supportingAssertionIds:[id(98)]},{...chosen,supportingAssertionIds:[]},{...answer,excluded:[]},{...answer,status:"unavailable",reason:"context_changed",excluded:[]}]){vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json(bad)));await expect(requestAdvice(request)).rejects.toThrow("Advice response does not match this request.");}
 });
 it("accepts reordered exact assertion scope and presents a fixed malformed-stock error",async()=>{
  const reordered={venueId:scope.venueId,tenantId:scope.tenantId,actorId:scope.actorId,actorUserId:scope.actorUserId};
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({scope:reordered,canonicalRequest:JSON.stringify(assertion),receipt})));
  expect((await submitAssertion(assertion)).status).toBe("confirmed");
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(Response.json({private:"SYNTHETIC_NOT_FOR_ERROR_COPY"})));
  await expect(loadDiscovery("")).rejects.toThrow("The stock list couldn't be read. Try again.");
 });
 it("does not blame the chosen place when the stock itself can't be read",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message:"x"},{status:503})));const failed=await loadDiscovery("").catch((e:Error)=>e) as Error;
  expect(failed.message).toBe("The stock list can't be read right now. Nothing has changed. Try again in a moment.");expect(failed).not.toBeInstanceOf(DiscoveryRefusedError);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message:"x"},{status:400})));await expect(loadDiscovery("")).rejects.toThrow("Choose where to look");
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message:"x"},{status:413})));await expect(loadDiscovery("")).rejects.toThrow("more wines or recorded facts than Discover can show");
 });
 it("says when stock is too large to read, and keeps that apart from a request that is too long",async()=>{
  const answer=(message:string)=>vi.stubGlobal("fetch",vi.fn(async()=>Response.json({message},{status:413})));
  answer(DISCOVER_TOO_LARGE_MESSAGE);await expect(requestAdvice(request)).rejects.toThrow(DISCOVER_TOO_LARGE_MESSAGE);await expect(recheckWine(scope,candidate.packageId)).rejects.toThrow(DISCOVER_TOO_LARGE_MESSAGE);
  answer("Operation is too large.");await expect(requestAdvice(request)).rejects.toThrow("Advice is unavailable.");await expect(recheckWine(scope,candidate.packageId)).rejects.toThrow("Availability cannot be confirmed.");
 });
 it("keeps a refusal of a stock check that came just before the time limit, even when its words never arrive",async()=>{
  vi.useFakeTimers();try{for(const status of [401,403]){
   vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(done=>{setTimeout(()=>done(new Response(new ReadableStream(),{status})),14_500);})));
   let ended:unknown;void recheckWine(scope,candidate.packageId).catch(e=>{ended=e;});await vi.advanceTimersByTimeAsync(17_000);expect(ended).toBeInstanceOf(AccessEndedError);
  }}finally{vi.useRealTimers();}
 });
 it("stops a stock check that gets no answer, or only part of one, and never cuts off a save of wine facts",async()=>{
  vi.useFakeTimers();try{
   for(const answer of [()=>new Promise<Response>(()=>{}),async()=>new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode("{"));}}),{headers:{"Content-Type":"application/json"}})]){
    let signal:AbortSignal|null|undefined;vi.stubGlobal("fetch",vi.fn((_url:string,init?:RequestInit)=>{signal=init?.signal;return answer();}));
    let ended="";void recheckWine(scope,candidate.packageId).catch((e:Error)=>{ended=e.message;});
    await vi.advanceTimersByTimeAsync(14_999);expect(ended).toBe("");
    await vi.advanceTimersByTimeAsync(1);expect(ended).toBe(READ_TIMEOUT_MESSAGE);expect(signal?.aborted).toBe(true);
   }
   let settled=false,sent:RequestInit|undefined;vi.stubGlobal("fetch",vi.fn((_url:string,init?:RequestInit)=>{sent=init;return new Promise<Response>(()=>{});}));
   void submitAssertion(assertion).then(()=>{settled=true;});await vi.advanceTimersByTimeAsync(60_000);expect(settled).toBe(false);expect(sent?.signal).toBeUndefined();
  }finally{vi.useRealTimers();}
 });
});
