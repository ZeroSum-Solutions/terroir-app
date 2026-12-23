import {afterEach,describe,it,expect,vi} from "vitest";
import {submitPosImport,submitPreparedPosImport,loadPosImportCatalog} from "./pos-import-api";
import {preparePosImport} from "@/domains/pilot/pos/import-contract";
import {importRequest,importAck,catalog,actorUserId,scope,id} from "@/domains/pilot/pos/import.fixtures.test-helper";
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
describe("exact synthetic import transport",()=>{
 it("retries byte-identical retained requests after a lost full acknowledgement",async()=>{const request=await importRequest(),ack=await importAck(request),bodies:string[]=[];let lose=true;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{bodies.push(String(init?.body));if(lose)throw new Error("lost acknowledgement");return Response.json({...ack,receipt:{...ack.receipt,replayed:true}});}));expect(await submitPosImport(request,()=>true)).toEqual({status:"uncertain"});lose=false;expect(await submitPosImport(request,()=>true)).toMatchObject({status:"confirmed",receipt:{replayed:true}});expect(bodies[0]).toBe(bodies[1]);});
 it("fails closed for changed acknowledgements, denied access and forged retained digests",async()=>{const request=await importRequest(),ack=await importAck(request);for(const body of [{...ack,requestSha256:"0".repeat(64)},{...ack,canonicalRequest:ack.canonicalRequest+" "},{...ack,receipt:{...ack.receipt,rows:ack.receipt.rows.slice(1)}}]){vi.stubGlobal("fetch",vi.fn(async()=>Response.json(body)));expect(await submitPosImport(request,()=>true)).toEqual({status:"uncertain"});}const fetch=vi.fn(async()=>Response.json({code:"pos_import_denied"},{status:403}));vi.stubGlobal("fetch",fetch);expect(await submitPosImport(request,()=>true)).toEqual({status:"uncertain"});fetch.mockClear();expect(await submitPosImport({...request,command:{...request.command,reviewSha256:"0".repeat(64)}},()=>true)).toEqual({status:"uncertain"});expect(fetch).not.toHaveBeenCalled();});
 it("accepts only explicit final conflicts and checks catalog actor/scope with fresh no-store reads",async()=>{const request=await importRequest();vi.stubGlobal("fetch",vi.fn(async()=>Response.json({code:"pos_import_rejected"},{status:409})));expect(await submitPosImport(request,()=>true)).toEqual({status:"rejected"});const fetch=vi.fn(async()=>Response.json(catalog));vi.stubGlobal("fetch",fetch);expect(await loadPosImportCatalog(actorUserId,scope)).toEqual(catalog);expect(fetch.mock.calls[0]).toEqual([expect.stringContaining("/api/pilot/pos/import?businessId="),{cache:"no-store",signal:expect.any(AbortSignal)}]);vi.stubGlobal("fetch",vi.fn(async()=>Response.json({...catalog,actorUserId:id(99)})));await expect(loadPosImportCatalog(actorUserId,scope)).rejects.toThrow();});
});

describe("C4 mandatory synchronous final dispatch boundary",()=>{
 it("runs its guard after the final deferred validation SHA and blocks without dispatch",async()=>{
  const prepared=await preparePosImport(await importRequest()),original=crypto.subtle.digest.bind(crypto.subtle),fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
  let release!:()=>void,entered!:()=>void,count=0;const held=new Promise<void>(resolve=>{entered=resolve;});
  vi.spyOn(crypto.subtle,"digest").mockImplementation((algorithm,data)=>{if(++count!==2)return original(algorithm,data);entered();return new Promise<ArrayBuffer>((resolve,reject)=>{release=()=>{void original(algorithm,data).then(resolve,reject);};});});
  let allowed=true;const guard=vi.fn(()=>allowed),pending=submitPreparedPosImport(prepared,guard);await held;expect(guard).not.toHaveBeenCalled();allowed=false;release();
  expect(await pending).toEqual({status:"blocked"});expect(guard).toHaveBeenCalledTimes(1);expect(fetcher).not.toHaveBeenCalled();
 });
 it("requires literal synchronous true, refusing false, throwing and accidental async callbacks",async()=>{
  const request=await importRequest(),fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
  for(const guard of [()=>false,()=>{throw new Error("storage refused");},(async()=>true) as unknown as (body:string)=>boolean])expect(await submitPosImport(request,guard)).toEqual({status:"blocked"});
  expect(fetcher).not.toHaveBeenCalled();
 });
 it("freezes the outgoing canonical body before asynchronous validation, independently of caller mutations",async()=>{
  const request=await importRequest(),ack=await importAck(request),expected=ack.canonicalRequest,original=crypto.subtle.digest.bind(crypto.subtle);let release!:()=>void,entered!:()=>void,first=true;
  const held=new Promise<void>(resolve=>{entered=resolve;});vi.spyOn(crypto.subtle,"digest").mockImplementation((algorithm,data)=>{if(!first)return original(algorithm,data);first=false;entered();return new Promise<ArrayBuffer>((resolve,reject)=>{release=()=>{void original(algorithm,data).then(resolve,reject);};});});
  const fetcher=vi.fn(async()=>Response.json(ack));vi.stubGlobal("fetch",fetcher);const pending=submitPosImport(request,body=>body===expected);await held;request.command.fileName="caller-mutated.csv";request.command.rows[0].reason="caller-mutated";release();
  expect(await pending).toMatchObject({status:"confirmed"});expect(fetcher.mock.calls[0]).toEqual([expect.stringContaining("/api/pilot/pos/import?"),expect.objectContaining({method:"POST",body:expected})]);
 });
});

it("prepared dispatch checks the exact minted body and digest, rejects forged copies and preserves nested immutability",async()=>{
 const request=await importRequest(),ack=await importAck(request),prepared=await preparePosImport(request),fetcher=vi.fn(async()=>Response.json(ack));vi.stubGlobal("fetch",fetcher);
 const guard=vi.fn((body:string,digest:string)=>body===ack.canonicalRequest&&digest===ack.requestSha256);expect(await submitPreparedPosImport(prepared,guard)).toMatchObject({status:"confirmed"});expect(guard).toHaveBeenCalledExactlyOnceWith(prepared.body,prepared.requestSha256);expect(fetcher).toHaveBeenCalledTimes(1);
 fetcher.mockClear();expect(await submitPreparedPosImport({...prepared},guard)).toEqual({status:"uncertain"});expect(fetcher).not.toHaveBeenCalled();expect(Object.isFrozen(prepared.request.command.rows)).toBe(true);
});
