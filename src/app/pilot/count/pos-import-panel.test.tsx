import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import * as recovery from "@/domains/pilot/pos/import-recovery";
import {StockWorkspaceLoader} from "../service/stock-workspace";
import {PosImportPanel} from "./pos-import-panel";
import {csv,catalog,actorUserId,scope,id,importAck,importRequest} from "@/domains/pilot/pos/import.fixtures.test-helper";
import {readPosImportRecovery,posImportKey} from "@/domains/pilot/pos/import-recovery";
import {preparePosImport,type PosImportRequest} from "@/domains/pilot/pos/import-contract";
const boundaries=vi.hoisted(()=>({validation:null as null|{entered:()=>void;wait:Promise<void>},construction:null as null|{entered:()=>void;wait:Promise<void>},acknowledgement:null as null|{entered:()=>void;wait:Promise<void>}}));
vi.mock("@/domains/pilot/pos/import-contract",async importOriginal=>{
 const actual=await importOriginal<typeof import("@/domains/pilot/pos/import-contract")>();
 return {...actual,matchesPosImportAcknowledgement:async(...args:Parameters<typeof actual.matchesPosImportAcknowledgement>)=>{const value=await actual.matchesPosImportAcknowledgement(...args),gate=boundaries.acknowledgement;if(gate){boundaries.acknowledgement=null;gate.entered();await gate.wait;}return value;},validatePosImportRequest:async(...args:Parameters<typeof actual.validatePosImportRequest>)=>{const value=await actual.validatePosImportRequest(...args),gate=boundaries.validation;if(gate){boundaries.validation=null;gate.entered();await gate.wait;}return value;},
 makePosImportRequest:async(...args:Parameters<typeof actual.makePosImportRequest>)=>{const value=await actual.makePosImportRequest(...args),gate=boundaries.construction;if(gate){boundaries.construction=null;gate.entered();await gate.wait;}return value;}};
});
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return {motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root,container:HTMLDivElement;const confirmed=vi.fn();
beforeEach(()=>{localStorage.clear();confirmed.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{boundaries.validation=null;boundaries.construction=null;boundaries.acknowledgement=null;await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function until(condition:()=>boolean){for(let attempt=0;attempt<100;attempt++){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("Import outcome did not settle");}
async function click(label:string){const target=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!target)throw new Error(`Missing ${label}`);await act(async()=>target.click());}
function field(label:string){const target=container.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>(`[aria-label="${label}"]`);if(!target)throw new Error(`Missing ${label}`);return target;}
async function fill(label:string,value:string){const target=field(label),prototype=target instanceof HTMLSelectElement?HTMLSelectElement.prototype:target instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(target,value);target.dispatchEvent(new Event(target instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}
async function mount(){await act(async()=>root.render(<PosImportPanel actorUserId={actorUserId} scope={scope} onConfirmed={confirmed}/>));await click("Import sales evidence");await until(()=>!!container.querySelector('[aria-label="Synthetic CSV content"]')||!!container.textContent?.includes("storage is unavailable or corrupt"));}
async function parse(content=csv){await fill("Synthetic CSV content",content);await click("Parse and retain file review");}
async function reviewAll(){for(const n of [1,2,3]){await fill(`Row ${n} disposition`,n===3?"excluded":"accepted");if(n!==3){await fill(`Row ${n} approved package`,id(16));await fill(`Row ${n} reviewed commercial ml`,"150");}await fill(`Row ${n} review reason`,n===3?"Excluded by review":"Reviewed exact package and ml");}}
async function confirm(){await act(async()=>field("I reviewed every import row").click());await fill("Type IMPORT to confirm","import");}
describe("retained synthetic import workflow",()=>{
 it("keeps unparsed edits across equivalent scope refresh and blocks navigation and closing",async()=>{
  const fetch=vi.fn(async()=>Response.json(catalog));vi.stubGlobal("fetch",fetch);await mount();
  await fill("Synthetic CSV content",csv);await fill("Import file name","unsaved.csv");
  await act(async()=>root.render(<PosImportPanel actorUserId={actorUserId} scope={{...scope}} onConfirmed={confirmed}/>));
  expect(field("Synthetic CSV content").value).toBe(csv);expect(field("Import file name").value).toBe("unsaved.csv");expect(fetch).toHaveBeenCalledTimes(1);
  const navigation=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(navigation);expect(navigation.defaultPrevented).toBe(true);
  const unload=new Event("beforeunload",{cancelable:true});window.dispatchEvent(unload);expect(unload.defaultPrevented).toBe(true);
  await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());
  expect(container.textContent).toContain("Resolve the retained batch");expect(field("Synthetic CSV content").value).toBe(csv);
 });
 it("clears the old confirmation when conflicting recovery replaces its reviewed draft",async()=>{
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(catalog)));await mount();await parse();await reviewAll();await confirm();
  const changed=readPosImportRecovery(actorUserId,scope);changed.draft.reviews[0].reason="Other tab reviewed this row";localStorage.setItem(posImportKey(actorUserId,scope),JSON.stringify(changed));
  await fill("Row 1 review reason","Conflicting local change");expect(container.textContent).toContain("retained review changed");
  await click("Reload import recovery");await until(()=>!!container.querySelector('[aria-label="I reviewed every import row"]'));
  expect(field("Row 1 review reason").value).toBe("Other tab reviewed this row");expect((field("I reviewed every import row") as HTMLInputElement).checked).toBe(false);expect(field("Type IMPORT to confirm").value).toBe("");
  expect([...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()==="Retain and commit reviewed batch")!.disabled).toBe(true);
 });
 it("blocks a mismatched stored request digest before retry and keeps the original bytes",async()=>{
  const bodies:string[]=[];vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);bodies.push(String(init.body));throw new Error("lost");}));
  await mount();await parse();await reviewAll();await confirm();await click("Retain and commit reviewed batch");await until(()=>bodies.length===1&&container.textContent?.includes("Batch confirmation uncertain")===true);
  const saved=readPosImportRecovery(actorUserId,scope);saved.journal!.request.command.fileName="changed.csv";const bytes=JSON.stringify(saved);localStorage.setItem(posImportKey(actorUserId,scope),bytes);
  await click("Retry exact retained batch");await until(()=>container.textContent?.includes("digest is invalid")??false);
  expect(bodies).toHaveLength(1);expect(localStorage.getItem(posImportKey(actorUserId,scope))).toBe(bytes);
  await act(async()=>root.unmount());root=createRoot(container);await mount();expect(container.textContent).toContain("storage is unavailable or corrupt");expect(bodies).toHaveLength(1);
 });
 it("keeps the in-flight commit locked across equivalent scope refresh and shows its acknowledgement",async()=>{
  let finish:((response:Response)=>void)|undefined;const bodies:string[]=[];const fetch=vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);bodies.push(String(init.body));return new Promise<Response>(resolve=>{finish=resolve;});});vi.stubGlobal("fetch",fetch);
  await mount();await parse();await reviewAll();await confirm();await click("Retain and commit reviewed batch");await until(()=>bodies.length===1);
  await act(async()=>root.render(<PosImportPanel actorUserId={actorUserId} scope={{...scope}} onConfirmed={confirmed}/>));
  expect(fetch.mock.calls.filter(([,init])=>init?.method!=="POST")).toHaveLength(1);expect([...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()==="Retry exact retained batch")!.disabled).toBe(true);
  await act(async()=>finish!(Response.json(await importAck(JSON.parse(bodies[0]) as PosImportRequest))));await until(()=>container.textContent?.includes("Batch confirmed")??false);
  expect(confirmed).toHaveBeenCalledTimes(1);expect(bodies).toHaveLength(1);expect(readPosImportRecovery(actorUserId,scope).journal?.status).toBe("confirmed");
 });
 it("does not read before opening, never auto-writes, and reloads partial row review without choosing identity",async()=>{const fetch=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(catalog));vi.stubGlobal("fetch",fetch);await act(async()=>root.render(<PosImportPanel actorUserId={actorUserId} scope={scope} onConfirmed={confirmed}/>));expect(fetch).not.toHaveBeenCalled();await click("Import sales evidence");await parse();expect(field("Row 1 disposition").value).toBe("unreviewed");await fill("Row 1 disposition","accepted");expect(field("Row 1 approved package").value).toBe("");expect(field("Row 1 reviewed commercial ml").value).toBe("");await fill("Row 1 approved package",id(16));await fill("Row 1 reviewed commercial ml","150");await fill("Row 1 review reason","Reviewed exact format");const saved=readPosImportRecovery(actorUserId,scope);await act(async()=>root.unmount());root=createRoot(container);await mount();expect(field("Row 1 approved package").value).toBe(id(16));expect(field("Row 1 reviewed commercial ml").value).toBe("150");expect(field("Row 2 disposition").value).toBe("unreviewed");expect(readPosImportRecovery(actorUserId,scope)).toEqual(saved);expect(fetch.mock.calls.every(([,init])=>!init?.method||init.method==="GET")).toBe(true);});
 it("locks a complete atomic request after loss, reloads it and retries only exact original JSON", async () => {
  let lose = true;
  const bodies: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
   if (init?.method !== "POST") return Response.json(catalog);
   bodies.push(String(init.body));
   if (lose) throw new Error("lost acknowledgement");
   const request = JSON.parse(String(init.body)) as PosImportRequest;
   const ack = await importAck(request);
   return Response.json({ ...ack, receipt: { ...ack.receipt, replayed: true } });
  }));
  await mount(); await parse(); await reviewAll(); await confirm();
  await click("Retain and commit reviewed batch");
  // A frozen uncertain journal appears before transport validation completes.
  // Reload only after the first POST actually lost its acknowledgement.
  await until(() => bodies.length === 1 && [...container.querySelectorAll<HTMLButtonElement>("button")]
   .some(button => button.textContent?.trim() === "Retry exact retained batch" && !button.disabled));
  expect(container.textContent).toContain("Batch confirmation uncertain");
  expect(field("Synthetic CSV content").disabled).toBe(true);
  const saved = readPosImportRecovery(actorUserId, scope);
  expect(saved.journal?.request.command.rows).toHaveLength(3);
  expect(saved.journal?.status).toBe("uncertain");
  await act(async () => root.unmount()); root = createRoot(container); lose = false;
  await mount(); await click("Retry exact retained batch");
  await until(() => container.textContent?.includes("exact batch replay confirmed") ?? false);
  expect(bodies).toHaveLength(2); expect(bodies[0]).toBe(bodies[1]);
  expect(container.textContent).toContain("exact batch replay confirmed");
  expect(container.textContent).toContain("Row 3: excluded"); expect(confirmed).toHaveBeenCalledTimes(1);
 });
 it("invalidates confirmation after an edit and keeps every invalid source row visible and unsent",async()=>{const fetch=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(catalog));vi.stubGlobal("fetch",fetch);await mount();await parse();await reviewAll();await confirm();await fill("Row 1 review reason","Revised reason");expect((field("I reviewed every import row") as HTMLInputElement).checked).toBe(false);expect(field("Type IMPORT to confirm").value).toBe("");await parse(csv.replace("2026-10-10T12:00:00Z","2026-02-30T12:00:00Z"));expect(container.querySelectorAll('[aria-label^="Source row "]')).toHaveLength(3);expect(container.textContent).toContain("This row remains visible and unsent");expect(fetch.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(0);});
 it("blocks corrupt/refused storage and suppresses old-account acknowledgements from a replacement view",async()=>{let finish:((response:Response)=>void)|undefined;const bodies:string[]=[];const fetch=vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);bodies.push(String(init.body));return new Promise<Response>(resolve=>{finish=resolve;});});vi.stubGlobal("fetch",fetch);await mount();await parse();await reviewAll();await confirm();await act(async()=>{const target=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()==="Retain and commit reviewed batch")!;target.click();await new Promise(resolve=>setTimeout(resolve,0));});await until(()=>bodies.length===1);expect(bodies).toHaveLength(1);await act(async()=>root.render(<PosImportPanel key="new-account" actorUserId={id(99)} scope={scope} onConfirmed={confirmed}/>));const request=JSON.parse(bodies[0]) as PosImportRequest;await act(async()=>finish!(Response.json(await importAck(request))));expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).not.toContain("Batch confirmed");expect(readPosImportRecovery(actorUserId,scope).journal?.status).toBe("uncertain");
  await act(async()=>root.unmount());root=createRoot(container);localStorage.setItem(posImportKey(actorUserId,scope),"corrupt");await mount();expect(container.textContent).toContain("storage is unavailable or corrupt");expect(container.querySelector('[aria-label="Synthetic CSV content"]')).toBeNull();expect(localStorage.getItem(posImportKey(actorUserId,scope))).toBe("corrupt");
 });
 it("preserves the retained unsent review when storage refuses an edit",async()=>{vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?Promise.reject(new Error("lost")):Response.json(catalog)));await mount();await parse();const saved=localStorage.getItem(posImportKey(actorUserId,scope));const original=globalThis.localStorage;vi.stubGlobal("localStorage",{getItem:original.getItem.bind(original),setItem:()=>{throw new Error("quota");}});await fill("Row 1 disposition","excluded");expect(container.textContent).toContain("storage refused the edit");expect(localStorage.getItem(posImportKey(actorUserId,scope))).toBe(saved);expect([...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()==="Parse and retain file review")!.disabled).toBe(true);});
 it("pages every source row without changing retained review or making a writer request",async()=>{
  const fetch=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(catalog));vi.stubGlobal("fetch",fetch);await mount();const lines=csv.split("\n");await parse(lines[0]+"\n"+Array.from({length:21},(_,n)=>lines[1].replace("Sale-A",`Sale-${n}`)).join("\n"));
  expect(container.querySelectorAll('[aria-label^="Source row "]')).toHaveLength(20);await fill("Row 1 disposition","excluded");await fill("Row 1 review reason","Reviewed exclusion");expect(field("Row 1 review reason").getAttribute("aria-invalid")).toBe("false");const saved=readPosImportRecovery(actorUserId,scope);await click("Next source rows");expect(container.textContent).toContain("Rows 21–21 of 21");expect(container.querySelectorAll('[aria-label^="Source row "]')).toHaveLength(1);expect(document.activeElement?.textContent).toBe("Source row review");await click("Previous source rows");expect(field("Row 1 review reason").value).toBe("Reviewed exclusion");expect(readPosImportRecovery(actorUserId,scope)).toEqual(saved);expect(fetch.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(0);
 });

 it("preserves a file BOM for explicit dialect refusal instead of hashing silently altered bytes",async()=>{
  const fetch=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(catalog));vi.stubGlobal("fetch",fetch);await mount();const input=field("Synthetic CSV file"),file=new File([new TextEncoder().encode("\ufeff"+csv)],"bom.csv",{type:"text/csv"});Object.defineProperty(input,"files",{configurable:true,value:[file]});await act(async()=>input.dispatchEvent(new Event("change",{bubbles:true})));await until(()=>field("Synthetic CSV content").value.startsWith("\ufeff"));await click("Parse and retain file review");expect(container.textContent).toContain("no quotes or control characters");expect(readPosImportRecovery(actorUserId,scope).draft.content).toBe("");expect(fetch.mock.calls.filter(([,init])=>init?.method==="POST")).toHaveLength(0);
 });

});

function deferredBoundary(which:"validation"|"construction"|"acknowledgement"){
 let release!:()=>void,entered!:()=>void;const wait=new Promise<void>(resolve=>{release=resolve;}),reached=new Promise<void>(resolve=>{entered=resolve;});boundaries[which]={entered,wait};return {release,reached};
}
async function clickUntil(label:string,reached:Promise<void>){const target=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!target)throw new Error(`Missing ${label}`);await act(async()=>{target.click();await reached;});}
async function readyTransport(){
 const bodies:string[]=[];let posted!:()=>void;const reached=new Promise<void>(resolve=>{posted=resolve;});
 vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);bodies.push(String(init.body));posted();throw new Error("lost acknowledgement");}));
 await mount();await parse();await reviewAll();await confirm();return {bodies,firstPost:reached};
}
describe("C4 deferred initial/retry dispatch and settlement snapshots",()=>{
 for(const retry of [false,true])it.each(["formatting only","valid status","corrupt","removed","read failure"] as const)(`${retry?"retry":"initial"} refuses %s changed during final validation without settlement`,async mode=>{
  const {bodies,firstPost}=await readyTransport();if(retry)await clickUntil("Retain and commit reviewed batch",firstPost);
  const gate=deferredBoundary("validation"),settle=vi.spyOn(recovery,"settlePosImportSnapshot");await clickUntil(retry?"Retry exact retained batch":"Retain and commit reviewed batch",gate.reached);
  const key=posImportKey(actorUserId,scope),original=globalThis.localStorage,raw=original.getItem(key)!;
  const changed=mode==="formatting only"?JSON.stringify(JSON.parse(raw),null,2):mode==="valid status"?JSON.stringify({...JSON.parse(raw),journal:{...JSON.parse(raw).journal,status:"rejected"}}):mode==="corrupt"?"{corrupt":null;
  if(mode==="read failure")vi.stubGlobal("localStorage",{getItem:()=>{throw new Error("read refused");},setItem:original.setItem.bind(original)});else if(changed===null)original.removeItem(key);else original.setItem(key,changed);
  await act(async()=>gate.release());expect(bodies).toHaveLength(retry?1:0);expect(settle).not.toHaveBeenCalled();expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).toContain("no batch was sent");expect(original.getItem(key)).toBe(mode==="read failure"?raw:changed);
 });
 for(const retry of [false,true])it(`${retry?"retry":"initial"} refuses a generation/account change held at final validation`,async()=>{
  const {bodies,firstPost}=await readyTransport();if(retry)await clickUntil("Retain and commit reviewed batch",firstPost);
  const gate=deferredBoundary("validation"),settle=vi.spyOn(recovery,"settlePosImportSnapshot");await clickUntil(retry?"Retry exact retained batch":"Retain and commit reviewed batch",gate.reached);
  const key=posImportKey(actorUserId,scope),raw=localStorage.getItem(key);await act(async()=>root.render(<PosImportPanel key="replacement-account" actorUserId={id(99)} scope={scope} onConfirmed={confirmed}/>));await act(async()=>gate.release());
  expect(bodies).toHaveLength(retry?1:0);expect(settle).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe(raw);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).not.toContain("Batch confirmed");
 });
 it.each(["formatting only","different draft"] as const)("does not adopt a competing %s before begin",async mode=>{
  const {bodies}=await readyTransport(),gate=deferredBoundary("construction");await clickUntil("Retain and commit reviewed batch",gate.reached);
  const key=posImportKey(actorUserId,scope),value=readPosImportRecovery(actorUserId,scope);if(mode==="different draft")value.draft.reviews[0].reason="A competing reviewed reason";
  const raw=JSON.stringify(value,null,2);localStorage.setItem(key,raw);await act(async()=>gate.release());await until(()=>container.textContent?.includes("snapshot changed")??false);expect(bodies).toHaveLength(0);expect(localStorage.getItem(key)).toBe(raw);expect(readPosImportRecovery(actorUserId,scope).journal).toBeNull();expect(container.textContent).toContain("snapshot changed");
 });
 it.each(["formatting only","corrupt","removed"] as const)("preserves %s bytes changed after dispatch before acknowledgement",async mode=>{
  const originalSettle=recovery.settlePosImportSnapshot;let settled!:()=>void;const settlement=new Promise<void>(resolve=>{settled=resolve;});vi.spyOn(recovery,"settlePosImportSnapshot").mockImplementation((snapshot,request,outcome,storage)=>{const next=originalSettle(snapshot,request,outcome,storage);settled();return next;});
  let entered!:()=>void,finish!:(value:Response)=>void;const posted=new Promise<void>(resolve=>{entered=resolve;});let body="";
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);body=String(init.body);entered();return new Promise<Response>(resolve=>{finish=resolve;});}));
  await mount();await parse();await reviewAll();await confirm();await clickUntil("Retain and commit reviewed batch",posted);const ack=await importAck(JSON.parse(body) as PosImportRequest),key=posImportKey(actorUserId,scope),raw=localStorage.getItem(key)!;
  const changed=mode==="formatting only"?JSON.stringify(JSON.parse(raw),null,2):mode==="corrupt"?"corrupt":null;if(changed===null)localStorage.removeItem(key);else localStorage.setItem(key,changed);
  await act(async()=>{finish(Response.json(ack));await settlement;});expect(localStorage.getItem(key)).toBe(changed);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).toContain("could not advance its exact retained snapshot");
 });
});

it("does not settle the unchanged old journal once an acknowledgement finishes validation for a replaced account",async()=>{
 let entered!:()=>void,finish!:(response:Response)=>void;const dispatched=new Promise<void>(resolve=>{entered=resolve;});let body="";
 vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);body=String(init.body);entered();return new Promise<Response>(resolve=>{finish=resolve;});}));
 await mount();await parse();await reviewAll();await confirm();await clickUntil("Retain and commit reviewed batch",dispatched);
 const key=posImportKey(actorUserId,scope),raw=localStorage.getItem(key),ack=await importAck(JSON.parse(body) as PosImportRequest),gate=deferredBoundary("acknowledgement"),settle=vi.spyOn(recovery,"settlePosImportSnapshot");
 await act(async()=>{finish(Response.json(ack));await gate.reached;});
 await act(async()=>root.render(<PosImportPanel key="other-user" actorUserId={id(99)} scope={scope} onConfirmed={confirmed}/>));await act(async()=>gate.release());
 expect(settle).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe(raw);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).not.toContain("Batch confirmed");
});

async function otherTabBatch(){
 const base=await importRequest(csv.replace("Sale-A","Other-sale")),request={...base,operationKey:id(799),command:{...base.command,fileName:"other-tab-reviewed.csv"}},prepared=await preparePosImport(request);
 const entries=new Map<string,string>(),store={getItem:(key:string)=>entries.get(key)??null,setItem:(key:string,value:string)=>{entries.set(key,value);}};
 const empty=recovery.capturePosImportSnapshot(actorUserId,scope,store),draft={fileName:request.command.fileName,content:request.command.content,reviews:request.command.rows.map(row=>({ordinal:row.ordinal,disposition:row.disposition,reason:row.reason,packageId:row.packageId,quantityMl:row.quantityMl===null?"":String(row.quantityMl)}))};
 return recovery.beginPosImportSnapshot(recovery.savePosImportDraftSnapshot(empty,draft,store)!,prepared,store)!.raw!;
}
describe("C4 actual panel end-to-end token transitions",()=>{
 it("refuses valid batch B installed after begin readback A, keeping the originally confirmed batch unsent",async()=>{
  const {bodies}=await readyTransport(),other=await otherTabBatch(),key=posImportKey(actorUserId,scope),backing=globalThis.localStorage;
  let armed=false,readback=false;const reads:string[]=[];
  vi.stubGlobal("localStorage",{getItem:(target:string)=>{const value=backing.getItem(target);if(target===key&&armed){reads.push(value!);if(!readback){readback=true;backing.setItem(key,other);}}return value;},setItem:(target:string,value:string)=>{backing.setItem(target,value);if(target===key&&JSON.parse(value).journal?.status==="uncertain")armed=true;}});
  await click("Retain and commit reviewed batch");await until(()=>container.textContent?.includes("snapshot changed")??false);
  expect(readback).toBe(true);expect(reads).toHaveLength(2);expect(JSON.parse(reads[0]).journal.request.command.fileName).toBe("synthetic-sales.csv");expect(reads[1]).toBe(other);expect(backing.getItem(key)).toBe(other);expect(bodies).toHaveLength(0);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).not.toContain("other-tab-reviewed.csv");
 });
 it.each(["formatting","state","corrupt","removed","read failure"] as const)("refuses %s at settlement consuming read after actual ACK validation",async mode=>{
  let entered!:()=>void,finish!:(response:Response)=>void;const dispatched=new Promise<void>(resolve=>{entered=resolve;});let body="";
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);body=String(init.body);entered();return new Promise<Response>(resolve=>{finish=resolve;});}));
  await mount();await parse();await reviewAll();await confirm();await clickUntil("Retain and commit reviewed batch",dispatched);
  const ack=await importAck(JSON.parse(body) as PosImportRequest),gate=deferredBoundary("acknowledgement");await act(async()=>{finish(Response.json(ack));await gate.reached;});
  const backing=globalThis.localStorage,key=posImportKey(actorUserId,scope),raw=backing.getItem(key)!,value=JSON.parse(raw);if(mode==="state")value.journal.status="rejected";
  const changed=mode==="removed"?null:mode==="corrupt"?"{corrupt":JSON.stringify(value,null,mode==="formatting"?2:undefined);let reads=0,writes=0;
  vi.stubGlobal("localStorage",{getItem:(target:string)=>{if(target===key){reads++;if(reads===1){if(mode==="read failure")throw new Error("refused");if(changed===null)backing.removeItem(key);else backing.setItem(key,changed);}}return backing.getItem(target);},setItem:(target:string,next:string)=>{writes++;backing.setItem(target,next);}});
  await act(async()=>gate.release());await until(()=>container.textContent?.includes("could not advance its exact retained snapshot")??false);
  expect(reads).toBe(1);expect(writes).toBe(0);expect(backing.getItem(key)).toBe(mode==="read failure"?raw:changed);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).not.toContain("Batch confirmed");
 });
 it("uses no value-only transition API through editing, dispatch, rejection and clear",async()=>{
  const legacy=[vi.spyOn(recovery,"savePosImportDraft"),vi.spyOn(recovery,"beginPosImport"),vi.spyOn(recovery,"settlePosImport"),vi.spyOn(recovery,"clearPosImport")];let posts=0;
  vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(catalog);posts++;return Response.json({code:"pos_import_rejected"},{status:409});}));
  await mount();await parse();await reviewAll();await confirm();const before=readPosImportRecovery(actorUserId,scope).draft;
  await click("Retain and commit reviewed batch");await until(()=>container.textContent?.includes("Batch rejected")??false);await click("Review rejected batch");
  expect(posts).toBe(1);expect(readPosImportRecovery(actorUserId,scope).draft).toEqual(before);expect(readPosImportRecovery(actorUserId,scope).journal).toBeNull();expect(field("Row 1 review reason").value).toBe(before.reviews[0].reason);for(const spy of legacy)expect(spy).not.toHaveBeenCalled();expect(confirmed).not.toHaveBeenCalled();
 });
});


it("retains unparsed CSV nodes through composed stock visibility checks and blocks hidden parse storage writes",async()=>{
 let resolve!:(response:Response)=>void,checking=false;
 const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?(checking?new Promise<Response>(done=>{resolve=done;}):Response.json(stock)):Response.json(catalog)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <PosImportPanel actorUserId={actorUserId} scope={scope} onConfirmed={confirmed}/>}</StockWorkspaceLoader>));
 await click("Import sales evidence");await until(()=>!!container.querySelector('[aria-label="Synthetic CSV content"]'));
 await fill("Synthetic CSV content",csv);await fill("Import file name","unsaved-private.csv");
 const node=field("Synthetic CSV content"),name=field("Import file name"),write=vi.spyOn(Storage.prototype,"setItem");checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(node.closest("[hidden][inert]")).not.toBeNull();await click("Parse and retain file review");expect(write).not.toHaveBeenCalled();
 await act(async()=>resolve(Response.json(stock)));
 expect(field("Synthetic CSV content")).toBe(node);expect(node.value).toBe(csv);expect(field("Import file name")).toBe(name);expect(name.value).toBe("unsaved-private.csv");expect(node.closest("[hidden]")).toBeNull();expect(write).not.toHaveBeenCalled();
});
it("keeps guarding an unconfirmed batch when the reload after a stock refresh fails",async()=>{
 const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};let fail=false,posts=0;
 vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>{if(init?.method==="POST"){posts++;return new Promise<Response>(()=>{});}if(url.startsWith("/api/pilot/stock"))return Response.json(stock);return fail?Response.json({},{status:503}):Response.json(catalog);}));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{(_data,refresh)=><><button onClick={refresh}>Count recorded</button><PosImportPanel actorUserId={actorUserId} scope={scope} onConfirmed={confirmed}/></>}</StockWorkspaceLoader>));
 await click("Import sales evidence");await until(()=>!!container.querySelector('[aria-label="Synthetic CSV content"]'));await parse();await reviewAll();await confirm();await click("Retain and commit reviewed batch");await until(()=>posts===1);
 fail=true;await click("Count recorded");await until(()=>container.textContent!.includes("package choices are unavailable"));
 const stays=()=>["beforeunload","terroir:workspace-navigation"].every(name=>{const e=new Event(name,{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;});
 expect(readPosImportRecovery(actorUserId,scope).journal?.status).toBe("uncertain");expect(container.textContent).toContain("A send that isn’t confirmed yet is still kept on this device");expect(stays()).toBe(true);
 await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());expect(container.textContent).toContain("Retry import access and recovery");
 fail=false;await click("Retry import access and recovery");await until(()=>container.textContent!.includes("Batch confirmation uncertain"));expect(stays()).toBe(true);
});
