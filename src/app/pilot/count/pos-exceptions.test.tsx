import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {PosExceptions} from "./pos-exceptions";
import {PosPanel} from "./pos-panel";
import {SALES_REFUSED} from "./pos-api";
import {exceptionWorkspace} from "@/domains/pilot/pos/exceptions.fixtures.test-helper";
import {actorUserId,scope,id} from "@/domains/pilot/pos/fixtures.test-helper";
import {readPosRecovery,savePosDraft} from "@/domains/pilot/pos/recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root,container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function click(text:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);if(!b)throw new Error(`Missing ${text}`);await act(async()=>b.click());}
async function filter(value:string){const e=container.querySelector<HTMLSelectElement>('[aria-label="Show sales and pours"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value")!.set!.call(e,value);e.dispatchEvent(new Event("change",{bubbles:true}));});}
async function panel(){await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));await click("Sales records");}
describe("read-only reconciliation view",()=>{
 it("filters counts and exact identities without fetch or storage changes, and clears to full evidence",async()=>{
  const fetch=vi.fn();vi.stubGlobal("fetch",fetch);const storage=vi.spyOn(Storage.prototype,"setItem");await act(async()=>root.render(<PosExceptions workspace={exceptionWorkspace()}/>));
  expect(container.querySelectorAll("article")).toHaveLength(11);await filter("reversed_links");expect(container.querySelectorAll("article")).toHaveLength(1);expect(container.textContent).toContain("later undone");expect(container.textContent).toContain(id(103).slice(-6));
  await filter("ambiguous_revisions");expect(container.querySelectorAll("article")).toHaveLength(2);expect(container.textContent).toContain("latest can’t be told apart");await filter("commercial_status");expect(container.querySelectorAll("article")).toHaveLength(2);expect(container.textContent).not.toContain("PRIVATE_RAW_SOURCE_SENTINEL");
  await click("Clear filters");expect(container.querySelectorAll("article")).toHaveLength(11);expect(fetch).not.toHaveBeenCalled();expect(storage).not.toHaveBeenCalled();
 });
 it("distinguishes scoped empty, no matches and unavailable evidence",async()=>{
  const w=exceptionWorkspace();await act(async()=>root.render(<PosExceptions workspace={{...w,observations:[],events:[],links:[]}}/>));expect(container.textContent).toContain("No sales or pours are recorded");
  await act(async()=>root.render(<PosExceptions workspace={{...w,links:[]}}/>));await filter("reversed_links");expect(container.textContent).toContain("Nothing matches this filter");await click("Clear filters");
  await act(async()=>root.render(<PosExceptions workspace={{...w,permission:false}}/>));expect(container.textContent).toContain("don’t have access to sales records");expect(container.querySelector("select")).toBeNull();expect(container.textContent).not.toContain("0 records");
 });
 it("keeps a reviewed draft and retained ambiguous selection unchanged across every filter and reload",async()=>{
  const current=readPosRecovery(actorUserId,scope);savePosDraft(current,{...current.draft,sourceEventId:"Unfinished review",sourceRevision:"kept",observationId:id(106),physicalEventId:id(203)});
  const fetch=vi.fn(async(_url:string,_init?:RequestInit)=>Response.json(exceptionWorkspace()));vi.stubGlobal("fetch",fetch);await panel();await click("Enter a sale by hand");const input=container.querySelector<HTMLInputElement>('[aria-label="Till record number"]')!;expect(input.value).toBe("Unfinished review");const checkbox=container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;await act(async()=>checkbox.click());const confirmation=container.querySelector<HTMLInputElement>('[aria-label="Type RECORD to confirm"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(confirmation,"RECORD");confirmation.dispatchEvent(new Event("input",{bubbles:true}));});const saved=JSON.stringify(readPosRecovery(actorUserId,scope));
  for(const value of ["unlinked_sales","unmatched_pours","reversed_links","ambiguous_revisions","commercial_status","all"])await filter(value);
  expect(input.value).toBe("Unfinished review");expect(checkbox.checked).toBe(true);expect(confirmation.value).toBe("RECORD");expect(JSON.stringify(readPosRecovery(actorUserId,scope))).toBe(saved);await click("Match a sale to a pour");expect(container.textContent).toContain("Your choice is kept until you change it");const saleSelect=container.querySelector<HTMLSelectElement>('[aria-label="Sale not matched yet"]')!;expect(saleSelect.value).toBe(id(106));expect([...saleSelect.options].map(o=>o.value)).toEqual(["",id(106),id(101),id(108)]);expect(container.querySelector<HTMLSelectElement>('[aria-label="Pour that matches"]')!.selectedOptions[0].textContent).toContain("Saved choice needs checking");
  expect(fetch).toHaveBeenCalledTimes(1);expect(fetch.mock.calls.every(([,init])=>!init?.method||init.method==="GET")).toBe(true);
  await act(async()=>root.unmount());root=createRoot(container);await panel();expect(container.querySelectorAll("article")).toHaveLength(11);expect(JSON.stringify(readPosRecovery(actorUserId,scope))).toBe(saved);
 });
 it("never renders zero exceptions for failed reads, revocation or a late old-scope response",async()=>{
  let respond:((r:Response)=>void)|undefined;let call=0;
  const fetch=vi.fn(()=>{call++;if(call===1)return Promise.resolve(Response.json(exceptionWorkspace()));if(call===2)return new Promise<Response>(resolve=>{respond=resolve;});return Promise.resolve(Response.json({actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]}));});vi.stubGlobal("fetch",fetch);await panel();expect(container.querySelectorAll("article")).toHaveLength(11);
  await act(async()=>{window.dispatchEvent(new CustomEvent("terroir:session-changed"));});expect(container.querySelectorAll("article")).toHaveLength(0);expect(container.textContent).toContain("Checking your access");await act(async()=>{window.dispatchEvent(new CustomEvent("terroir:session-changed"));});expect(container.textContent).toContain(SALES_REFUSED);await act(async()=>respond!(Response.json(exceptionWorkspace())));expect(container.querySelectorAll("article")).toHaveLength(0);
  await act(async()=>root.unmount());root=createRoot(container);vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response("unavailable",{status:503})));await panel();expect(container.textContent).toContain("Sales records couldn’t be loaded");expect(container.textContent).not.toContain("0 records");
 });
});
