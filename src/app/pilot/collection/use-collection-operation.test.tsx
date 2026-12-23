import { act, useLayoutEffect } from "react";
import { createRoot,type Root } from "react-dom/client";
import { afterEach,beforeEach,describe,it,expect,vi } from "vitest";
import { createWorkspaceAccess, WorkspaceAccessContext } from "../service/workspace-access";
import * as recovery from "@/domains/pilot/collection/recovery";
import { useCollectionOperation } from "./use-collection-operation";
import { canonicalCollectionRequest,collectionRequestSchema,type CollectionWorkspace } from "@/domains/pilot/collection/contract";
import { readCollectionJournal } from "@/domains/pilot/collection/recovery";
const id=(n:number)=>`00000000-0000-0000-0000-${n.toString().padStart(12,"0")}`;
const data:CollectionWorkspace={actorUserId:id(1),scope:{actorId:id(2),tenantId:id(3)},tenantName:"Private",bottles:[],locations:[],identities:[],photos:[]};
const request=collectionRequestSchema.parse({version:1,actorUserId:data.actorUserId,scope:data.scope,operationKey:id(4),command:{version:1,kind:"location",name:"Cellar",parentLocationId:null,locationKind:"personal_cellar"}});
function Harness(){const op=useCollectionOperation(data,()=>{});return <><button disabled={op.blocked} onClick={()=>void op.send(request)}>Submit</button><button onClick={()=>void op.send(op.journal?.request??request)}>Retry</button><button onClick={()=>void op.send({...request,operationKey:id(20)})}>New</button><button onClick={op.discardRejected}>Clear rejected</button><p>{op.journal?.status}</p></>;}
const roots:Root[]=[];
beforeEach(()=>{(globalThis as typeof globalThis & {IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;localStorage.clear();});
afterEach(async()=>{for(const root of roots.splice(0))await act(async()=>root.unmount());document.body.innerHTML="";localStorage.clear();vi.useRealTimers();vi.restoreAllMocks();vi.unstubAllGlobals();});
async function mount(){const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<Harness/>));return {root,container};}
describe("collection transport concurrency",()=>{
 it("keeps a first instance's late confirmed receipt when a reopened retry loses acknowledgement",async()=>{
 const settles:Array<(r:Response)=>void>=[];vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(resolve=>settles.push(resolve))));const first=await mount();await act(async()=>first.container.querySelector<HTMLButtonElement>("button")!.click());await act(async()=>first.root.unmount());roots.splice(roots.indexOf(first.root),1);const second=await mount();await act(async()=>second.container.querySelectorAll<HTMLButtonElement>("button")[1].click());expect(settles).toHaveLength(2);
 const ack={actorUserId:data.actorUserId,scope:data.scope,operationKey:request.operationKey,canonicalRequest:canonicalCollectionRequest(request),receipt:{version:1,kind:"collection",action:"location",operationKey:id(4),tenantId:id(3),venueId:null,actorId:id(2),eventId:id(8),locationId:id(9),replayed:false}};
 await act(async()=>settles[0](Response.json(ack)));expect(readCollectionJournal(localStorage,data)?.status).toBe("confirmed");await act(async()=>settles[1](Response.json({},{status:503})));expect(readCollectionJournal(localStorage,data)?.receipt).toEqual(ack.receipt);expect(second.container.textContent).toContain("confirmed");
 });
 it("rejects a stale component's clear and old outcome while another instance has begun a new operation",async()=>{
 const settles:Array<(r:Response)=>void>=[];vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(resolve=>settles.push(resolve))));const first=await mount();await act(async()=>first.container.querySelector<HTMLButtonElement>("button")!.click());await act(async()=>settles[0](Response.json({code:"operation_rejected"},{status:409})));const second=await mount();await act(async()=>second.container.querySelectorAll<HTMLButtonElement>("button")[2].click());const pending=readCollectionJournal(localStorage,data);expect(pending?.request.operationKey).toBe(id(20));await act(async()=>first.container.querySelectorAll<HTMLButtonElement>("button")[3].click());expect(readCollectionJournal(localStorage,data)).toEqual(pending);expect(first.container.textContent).toContain("prepared");
 await act(async()=>settles[1](Response.json({},{status:503})));expect(readCollectionJournal(localStorage,data)?.request.operationKey).toBe(id(20));
 });
 it("freezes before transport, prevents same-tick double submit and recovers byte-identical lost acknowledgement",async()=>{
 let settle:((r:Response)=>void)|undefined;const bodies:string[]=[];vi.stubGlobal("fetch",vi.fn((_url:string,init:RequestInit)=>{expect(readCollectionJournal(localStorage,data)?.status).toBe("prepared");bodies.push(String(init.body));return new Promise<Response>(resolve=>{settle=resolve;});}));
 const first=await mount();const submit=first.container.querySelector<HTMLButtonElement>("button")!;expect(submit.disabled).toBe(false);await act(async()=>{submit.click();submit.click();});expect(bodies).toHaveLength(1);await act(async()=>settle?.(Response.json({},{status:503})));expect(first.container.textContent).toContain("uncertain");await act(async()=>first.root.unmount());roots.splice(roots.indexOf(first.root),1);const second=await mount();expect(second.container.textContent).toContain("uncertain");await act(async()=>second.container.querySelectorAll<HTMLButtonElement>("button")[1].click());expect(bodies).toHaveLength(2);expect(bodies[1]).toBe(bodies[0]);await act(async()=>settle?.(Response.json({actorUserId:data.actorUserId,scope:data.scope,operationKey:request.operationKey,canonicalRequest:canonicalCollectionRequest(request),receipt:{version:1,kind:"collection",action:"location",operationKey:id(4),tenantId:id(3),venueId:null,actorId:id(2),eventId:id(8),locationId:id(9),replayed:true}})));expect(second.container.textContent).toContain("confirmed");expect(readCollectionJournal(localStorage,data)?.status).toBe("confirmed");
 });
});


describe("a saved change that another tab settles first",()=>{
 const receipt={version:1,kind:"collection",action:"location",operationKey:id(4),tenantId:id(3),venueId:null,actorId:id(2),eventId:id(8),locationId:id(9),replayed:false};
 let operation:ReturnType<typeof useCollectionOperation>;
 async function waiting(refresh=()=>{}){
  recovery.beginCollectionOperation(localStorage,request,null);recovery.advanceCollectionOutcome(localStorage,request,{status:"uncertain"});
  function Capture(){const current=useCollectionOperation(data,refresh);useLayoutEffect(()=>{operation=current;});return null;}
  const root=createRoot(document.createElement("div"));roots.push(root);await act(async()=>root.render(<Capture/>));
  const transport=vi.fn();vi.stubGlobal("fetch",transport);return transport;
 }
 it("says it is recorded, reloads the collection and stays usable, without sending again",async()=>{
  const refresh=vi.fn(),transport=await waiting(refresh);recovery.advanceCollectionOutcome(localStorage,request,{status:"confirmed",receipt});
  await act(async()=>operation.send(request));
  expect(transport).not.toHaveBeenCalled();expect(operation.notice).toBe("Recorded in your collection.");expect(operation.blocked).toBe(false);expect(operation.busy).toBe(false);
  expect(operation.pending).toBe(false);expect(refresh).toHaveBeenCalledTimes(1);
 });
 it("says it was refused, and lets the refused change be cleared",async()=>{
  const transport=await waiting();recovery.advanceCollectionOutcome(localStorage,request,{status:"rejected"});
  await act(async()=>operation.send(request));
  expect(transport).not.toHaveBeenCalled();expect(operation.notice).toContain("This change was refused.");expect(operation.blocked).toBe(false);
  await act(async()=>operation.discardRejected());expect(readCollectionJournal(localStorage,data)).toBeNull();
 });
 it("still blocks when another tab replaced the change with a different one, or the device cannot save",async()=>{
  const transport=await waiting();recovery.advanceCollectionOutcome(localStorage,request,{status:"rejected"});recovery.clearCollectionRejected(localStorage,readCollectionJournal(localStorage,data)!);
  recovery.beginCollectionOperation(localStorage,{...request,operationKey:id(20)},null);
  await act(async()=>operation.send(request));
  expect(transport).not.toHaveBeenCalled();expect(operation.blocked).toBe(true);expect(operation.notice).toContain("nothing was sent");
  localStorage.clear();const second=await waiting();vi.spyOn(recovery,"beginCollectionOperation").mockImplementation(()=>{throw new Error("full");});
  await act(async()=>operation.send(request));expect(second).not.toHaveBeenCalled();expect(operation.blocked).toBe(true);
 });
});

describe("collection operation authorization leases",()=>{
 let operation:ReturnType<typeof useCollectionOperation>;
 function Capture({workspace=data}:{workspace?:CollectionWorkspace}){const current=useCollectionOperation(workspace,()=>{});useLayoutEffect(()=>{operation=current;});return null;}
 async function leased(){const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);const access=createWorkspaceAccess({});access.grant(true);const render=async()=>{await act(async()=>root.render(<WorkspaceAccessContext.Provider value={{access,generation:access.generation,allowed:true}}><Capture/></WorkspaceAccessContext.Provider>));};await render();return{root,access,render};}
 it("revokes captured send and discard before storage or transport, and never restores old callbacks on same-owner resume",async()=>{
  const {access,render}=await leased(),old=operation!;const transport=vi.fn();vi.stubGlobal("fetch",transport);const begin=vi.spyOn(recovery,"beginCollectionOperation"),clear=vi.spyOn(recovery,"clearCollectionRejected");
  access.invalidate();await act(async()=>{await old.send(request);old.discardRejected();});access.grant(true);await render();await act(async()=>{await old.send(request);old.discardRejected();});
  expect(transport).not.toHaveBeenCalled();expect(begin).not.toHaveBeenCalled();expect(clear).not.toHaveBeenCalled();
 });
 it("ignores a dispatched old-lease ACK before recovery mutation after visibility resume",async()=>{
  const {access,render}=await leased();let settle!:(response:Response)=>void;vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(done=>{settle=done;})));await act(async()=>{void operation!.send(request);});
  const raw=JSON.stringify(readCollectionJournal(localStorage,data));access.invalidate();access.grant(true);await render();const advance=vi.spyOn(recovery,"advanceCollectionOutcome");
  await act(async()=>settle(Response.json({actorUserId:data.actorUserId,scope:data.scope,operationKey:request.operationKey,canonicalRequest:canonicalCollectionRequest(request),receipt:{version:1,kind:"collection",action:"location",operationKey:id(4),tenantId:id(3),venueId:null,actorId:id(2),eventId:id(8),locationId:id(9),replayed:false}})));
  expect(advance).not.toHaveBeenCalled();expect(JSON.stringify(readCollectionJournal(localStorage,data))).toBe(raw);
 });
 it("does not regain a captured standalone A callback after A-to-B-to-A scope replacement",async()=>{
  const {root}=await mount();await act(async()=>root.render(<Capture/>));const old=operation!;
  await act(async()=>root.render(<Capture workspace={{...data,scope:{...data.scope,tenantId:id(90)}}}/>));await act(async()=>root.render(<Capture/>));const begin=vi.spyOn(recovery,"beginCollectionOperation"),transport=vi.fn();vi.stubGlobal("fetch",transport);
  await act(async()=>old.send(request));expect(begin).not.toHaveBeenCalled();expect(transport).not.toHaveBeenCalled();
 });
 it("blocks captured entry after an ordinary provider unmount while retaining dispatched-only settlement",async()=>{
  const {root}=await leased(),old=operation!;await act(async()=>root.unmount());roots.splice(roots.indexOf(root),1);const transport=vi.fn();vi.stubGlobal("fetch",transport);const begin=vi.spyOn(recovery,"beginCollectionOperation");
  await act(async()=>old.send(request));expect(begin).not.toHaveBeenCalled();expect(transport).not.toHaveBeenCalled();
 });
 it.each(["request","body"] as const)("bounds a hung %s and removes its auth witness while preserving exact uncertain recovery",async phase=>{
  await leased();vi.useFakeTimers();let release!:(response:Response)=>void,body!:(value:unknown)=>void;
  const response=Response.json({});if(phase==="body")vi.spyOn(response,"json").mockImplementation(()=>new Promise<unknown>(done=>{body=done;}));
  vi.stubGlobal("fetch",vi.fn(()=>phase==="request"?new Promise<Response>(done=>{release=done;}):Promise.resolve(response)));
  const add=vi.spyOn(window,"addEventListener"),remove=vi.spyOn(window,"removeEventListener");let pending!:Promise<void>;
  await act(async()=>{pending=operation!.send(request);});const frozen=readCollectionJournal(localStorage,data)!;expect(frozen.status).toBe("prepared");
  const witness=add.mock.calls.find(([type,listener])=>type==="terroir:session-changed"&&typeof listener==="function"&&listener.name==="revoke")?.[1];expect(witness).toBeDefined();
  await act(async()=>{await vi.advanceTimersByTimeAsync(60_000);await pending;});expect(remove).toHaveBeenCalledWith("terroir:session-changed",witness);
  const retained=readCollectionJournal(localStorage,data)!;expect(retained.status).toBe("uncertain");expect(retained.request).toEqual(frozen.request);const advance=vi.spyOn(recovery,"advanceCollectionOutcome");
  await act(async()=>{if(phase==="request")release(Response.json({}));else body({});});expect(advance).not.toHaveBeenCalled();expect(readCollectionJournal(localStorage,data)).toEqual(retained);
 });

});
