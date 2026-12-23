import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { PosPanel } from "./pos-panel";
import { SALES_REFUSED } from "./pos-api";
import { actorUserId,scope,workspace,observe,observation,receipt,id } from "@/domains/pilot/pos/fixtures.test-helper";
import { advancePosOutcome,beginPosOperation,emptyPosDraft,posKey } from "@/domains/pilot/pos/recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
vi.mock("./pos-test-files",()=>({PosTestFiles:({onConfirmed}:{onConfirmed:()=>void})=>createElement("button",{onClick:onConfirmed},"Test file saved")}));
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
/** The test storage keeps a spy's behaviour after restoreAllMocks, so each is put back by hand. */
const spied:{mockRestore():void}[]=[];
function onStorage(method:"getItem"|"setItem"|"removeItem"){const spy=vi.spyOn(localStorage,method);spied.push(spy);return spy;}
/** Every request ends with its test, so none counts as still running in the next one. */
afterEach(async()=>{await act(async()=>{for(const answer of [...sends,...reads])answer(Response.json({},{status:503}));});for(const spy of spied.splice(0))spy.mockRestore();await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
const labels=()=>[...container.querySelectorAll("button")].map(b=>b.textContent?.trim());
async function click(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!b)throw new Error(`Missing ${label}`);await act(async()=>b.click());}
async function fill(label:string,value:string){const e=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(e,value);e.dispatchEvent(new Event("input",{bubbles:true}));});}
async function mount(){await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));await click("Sales records");}
const key=posKey(actorUserId,scope);
const denied={actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]};
const allowed={...workspace,period:{from:"2026-11-07T17:00:00.000Z",to:"2026-12-22T17:00:00.000Z",latest:true,shortened:false}};
const LABEL="Synthetic kept sale";
const keepSend=()=>beginPosOperation({actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:LABEL,status:"uncertain"}},null);
const RETRY="Check and send the sales record again",AGAIN="Try loading sales records again";
type Answer=(response:Response)=>void;
/** Requests wait for `answer` once `holding`, so a test decides which reply arrives first. */
let holding=false;let reads:Answer[]=[];let sends:Answer[]=[];
beforeEach(()=>{holding=false;reads=[];sends=[];vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(done=>{sends.push(done);}):holding?new Promise<Response>(done=>{reads.push(done);}):Response.json(allowed)));});
const reply=(to:Answer|undefined,response:Response)=>act(async()=>{if(!to)throw new Error("Nothing was asked");to(response);});
const back=()=>act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
const acknowledged=()=>Response.json({actorUserId,scope,canonicalRequest:JSON.stringify(observe),receipt});
const SALE=observation.sourceEventId;
function watch(){const spies=[onStorage("getItem"),onStorage("setItem"),onStorage("removeItem")];return()=>spies.flatMap(spy=>spy.mock.calls.map(([name])=>String(name))).filter(name=>name.startsWith("terroir:pos"));}
function gone(){for(const text of [SALE,LABEL])expect(container.textContent).not.toContain(text);expect(labels()).not.toContain(RETRY);}
const refusals:[string,()=>Response][]=[["401",()=>Response.json({},{status:401})],["403",()=>Response.json({message:"x"},{status:403})]];
const elsewhere={...scope,venueId:id(98)};
const foreign:[string,()=>Response][]=[["another account's records",()=>Response.json({...allowed,actorUserId:id(99)})],["another venue's records",()=>Response.json({...allowed,scope:elsewhere})]];
const tooMany:[string,()=>Response][]=[["another account's 413",()=>Response.json({actorUserId:id(99),scope},{status:413})],["another venue's 413",()=>Response.json({actorUserId,scope:elsewhere},{status:413})]];
const otherReply:[string,()=>Response][]=[["another account's reply",()=>Response.json({actorUserId:id(99),scope,canonicalRequest:JSON.stringify(observe),receipt})],["another venue's reply",()=>Response.json({actorUserId,scope:elsewhere,canonicalRequest:JSON.stringify(observe),receipt})]];

describe("a sales request that is refused",()=>{
 it.each([...refusals,...foreign,...tooMany])("clears the sales and the kept record when a read gets %s, without touching storage",async(_name,refusal)=>{
  keepSend();const raw=localStorage.getItem(key);await mount();expect(container.textContent).toContain(SALE);expect(container.textContent).toContain(LABEL);
  holding=true;await click("Show older sales");const touched=watch();await reply(reads.at(-1),refusal());
  gone();expect(container.textContent).toContain(SALES_REFUSED);expect(touched()).toEqual([]);expect(localStorage.getItem(key)).toBe(raw);
  holding=false;await click(AGAIN);expect(container.textContent).toContain(SALE);expect(labels()).toContain(RETRY);
 });
 it.each([...refusals,...otherReply])("clears them when a send gets %s, and leaves the kept send exactly as it was",async(_name,refusal)=>{
  keepSend();const raw=localStorage.getItem(key);await mount();
  const touched=watch();await click(RETRY);const before=touched();expect(before).not.toEqual([]);await reply(sends[0],refusal());
  gone();expect(container.textContent).toContain(SALES_REFUSED);expect(touched()).toEqual(before);expect(localStorage.getItem(key)).toBe(raw);
  await click(AGAIN);expect(container.textContent).toContain(LABEL);expect(labels()).toContain(RETRY);
 });
 it.each([...refusals,...foreign])("removes them from the page, not only from sight, when the check on returning to the tab gets %s",async(_name,refusal)=>{
  keepSend();const raw=localStorage.getItem(key);await mount();holding=true;await back();await reply(reads.at(-1),refusal());
  gone();expect(container.textContent).toContain(SALES_REFUSED);expect(localStorage.getItem(key)).toBe(raw);
 });
 it("keeps them for a failure that says nothing about access",async()=>{
  keepSend();await mount();holding=true;await click("Show older sales");await reply(reads.at(-1),Response.json({},{status:503}));
  expect(container.textContent).toContain(SALE);await click(RETRY);await reply(sends[0],Response.json({},{status:503}));expect(container.textContent).toContain(LABEL);expect(container.textContent).toContain(SALE);
 });
});
describe("access that ends while something is on its way",()=>{
 it("doesn't offer or start a retry while other dates load",async()=>{
  keepSend();await mount();holding=true;await click("Show older sales");
  expect([...container.querySelectorAll("button")].find(b=>b.textContent===RETRY)?.disabled).toBe(true);await click(RETRY);expect(sends).toHaveLength(0);
 });
 it("starts no retry in the same instant as other dates are chosen, before the button is off",async()=>{
  keepSend();await mount();holding=true;const button=(label:string)=>[...container.querySelectorAll("button")].find(b=>b.textContent===label)!,touched=watch();
  await act(async()=>{button("Show older sales").click();expect(button(RETRY).disabled).toBe(false);button(RETRY).click();});
  expect(reads).toHaveLength(1);expect(sends).toHaveLength(0);expect(touched()).toEqual([]);
 });
 it("never lets a late reply to a send touch the kept record",async()=>{
  keepSend();const raw=localStorage.getItem(key);await mount();holding=true;await click("Test file saved");await click(RETRY);
  await reply(reads.at(-1),Response.json(denied));gone();
  const touched=watch();await reply(sends[0],acknowledged());expect(touched()).toEqual([]);expect(localStorage.getItem(key)).toBe(raw);gone();
 });
 it("drops a message about the kept record",async()=>{
  keepSend();await mount();advancePosOutcome(observe,{status:"rejected"});holding=true;await click(RETRY);
  expect(container.textContent).toContain("changed in another tab");await reply(reads.at(-1),Response.json(denied));
  expect(container.textContent).toContain(SALES_REFUSED);expect(container.textContent).not.toContain("changed in another tab");
 });
});
describe("an access answer asked for before a refusal",()=>{
 it.each([["no permission",()=>Response.json(denied)] as [string,()=>Response],...refusals])("doesn't bring the figures back after a read gets %s",async(_name,refusal)=>{
  localStorage.setItem(key,"corrupt");await mount();expect(container.textContent).toContain(SALE);
  holding=true;await back();expect(reads).toHaveLength(2);const[check,reload]=reads;
  expect(leaves()).toBe(true);await reply(reload,refusal());await reply(check,Response.json(allowed));expect(container.textContent).not.toContain(SALE);expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  holding=false;await back();expect(container.textContent).toContain(SALE);
 });
 it("brings the sales back only together with the kept record when just the access check succeeds",async()=>{
  keepSend();await mount();await click(RETRY);await reply(sends[0],Response.json({},{status:403}));gone();
  holding=true;await back();const[check,reload]=reads;await reply(reload,Response.json({},{status:503}));await reply(check,Response.json({},{status:503}));
  holding=false;await click("Retry feature access");gone();await click(AGAIN);expect(container.textContent).toContain(SALE);expect(labels()).toContain(RETRY);
 });
 it.each([["with",true],["without",false]])("brings the sales in only together with the kept record when the first read failed (%s an answer from the first check)",async(_name,together)=>{
  keepSend();holding=true;await mount();await reply(reads[0],Response.json({},{status:503}));gone();
  if(together){await back();const[,check,reload]=reads;await reply(reload,Response.json({},{status:503}));await reply(check,Response.json(allowed));}
  else{await back();const[,check,reload]=reads;await reply(reload,Response.json({},{status:503}));await reply(check,Response.json({},{status:503}));holding=false;await click("Retry feature access");}
  gone();holding=false;await click(AGAIN);expect(container.textContent).toContain(SALE);expect(labels()).toContain(RETRY);
 });
 it("doesn't bring them back after a send is refused during the check",async()=>{
  keepSend();const raw=localStorage.getItem(key);await mount();await click(RETRY);holding=true;await back();
  await reply(sends[0],Response.json({},{status:403}));await reply(reads.at(-1),Response.json(allowed));gone();expect(localStorage.getItem(key)).toBe(raw);
 });
});
describe("a sale whose request is still running",()=>{
 it.each(["visibility","signed-in"])("isn't sent a second time after the panel starts again (%s), and can be once the answer is in",async reason=>{
  keepSend();const raw=localStorage.getItem(key);await mount();await click(RETRY);expect(sends).toHaveLength(1);
  await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason}})));if(!labels().includes(RETRY))await click("Sales records");
  await click(RETRY);expect(sends).toHaveLength(1);expect(container.textContent).toContain("was still being sent, so it wasn’t sent again");expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  await reply(sends[0],acknowledged());expect(localStorage.getItem(key)).toBe(raw);
  await click(RETRY);expect(sends).toHaveLength(2);expect(container.textContent).not.toContain("still being sent");await reply(sends[1],acknowledged());expect(container.textContent).toContain("Sales record saved");
 });
});
describe("work still running when the person leaves or drops an edit",()=>{
 const LEAVE="Leave without sales edits",enabled=(label:string)=>[...container.querySelectorAll("button")].find(b=>b.textContent===label)?.disabled===false;
 it("ends a send: its answer writes and shows nothing, and the kept record stays not confirmed",async()=>{
  keepSend();const raw=localStorage.getItem(key);await mount();holding=true;await click("Test file saved");await click(RETRY);
  const broken=onStorage("getItem").mockImplementation(()=>{throw new Error("unavailable");});await reply(reads[0],Response.json(allowed));
  await click(LEAVE);broken.mockRestore();const touched=watch();await reply(sends[0],acknowledged());
  expect(touched()).toEqual([]);expect(localStorage.getItem(key)).toBe(raw);expect(container.textContent).not.toContain("Sales record saved");expect(leaves()).toBe(true);expect(enabled("Show older sales")).toBe(true);
 });
 it.each(["Show older sales","Test file saved"])("ends a read on leaving (%s), and leaves nothing waiting for it",async start=>{
  localStorage.setItem(key,"corrupt");await mount();holding=true;await click(start);await click(LEAVE);
  localStorage.removeItem(key);keepSend();const touched=watch();await reply(reads[0],Response.json(allowed));
  expect(touched()).toEqual([]);expect(container.textContent).not.toContain(LABEL);expect(leaves()).toBe(true);
  expect(container.textContent).not.toContain("Updating sales records");expect(enabled("Show older sales")).toBe(true);
  holding=false;await click(start==="Show older sales"?start:AGAIN);expect(container.textContent).toContain(LABEL);
 });
 it("ends a read on dropping an unsaved edit",async()=>{
  await mount();await click("Enter a sale by hand");const broken=[onStorage("getItem"),onStorage("setItem")];for(const spy of broken)spy.mockImplementation(()=>{throw new Error("unavailable");});
  await fill("Till record number","Synthetic-5");await click("Use what is saved");holding=true;await click("Show older sales");await click("Drop my last change");
  for(const spy of broken)spy.mockRestore();const touched=watch();await reply(reads[0],Response.json(allowed));
  expect(touched()).toEqual([]);expect(labels()).not.toContain("Enter a sale by hand");expect(leaves()).toBe(true);expect(enabled("Show older sales")).toBe(true);
 });
});
/** Whether the workspace menu, or closing the page, may leave this screen. */
function leaves(){return window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}));}
function unloads(){return window.dispatchEvent(new Event("beforeunload",{cancelable:true}));}
