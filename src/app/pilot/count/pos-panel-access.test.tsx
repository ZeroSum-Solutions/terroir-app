import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { PosPanel } from "./pos-panel";
import { shortRef } from "../service/service-words";
import { actorUserId,scope,workspace,observe } from "@/domains/pilot/pos/fixtures.test-helper";
import { beginPosOperation,emptyPosDraft,posKey } from "@/domains/pilot/pos/recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
const labels=()=>[...container.querySelectorAll("button")].map(b=>b.textContent?.trim());
async function click(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!b)throw new Error(`Missing ${label}`);await act(async()=>b.click());}
async function fill(label:string,value:string){const e=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(e,value);e.dispatchEvent(new Event("input",{bubbles:true}));});}
async function mount(){await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));await click("Sales records");}
const key=posKey(actorUserId,scope);
const denied={actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]};
const allowed={...workspace,period:{from:"2026-11-07T17:00:00.000Z",to:"2026-12-22T17:00:00.000Z",latest:true,shortened:false}};
const LABEL="Synthetic kept sale";
const keepSend=()=>beginPosOperation({actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:LABEL,status:"uncertain"}},null);
let answer:unknown;
beforeEach(()=>{answer=allowed;vi.stubGlobal("fetch",vi.fn(async()=>Response.json(answer)));});

describe("saved sales details without permission for sales records",()=>{
 it("neither reads nor shows them, keeps them as they are, and shows them again once access is back",async()=>{
  keepSend();const raw=localStorage.getItem(key);expect(raw).toContain(LABEL);
  answer=denied;const read=vi.spyOn(localStorage,"getItem");await mount();
  expect(container.textContent).toContain("Nothing was read");
  expect(container.textContent).not.toContain(LABEL);expect(container.textContent).not.toContain(shortRef(observe.operationKey));expect(container.textContent).not.toContain("Time of the sale");
  expect(labels()).not.toContain("Check and send the sales record again");
  expect(read.mock.calls.filter(([name])=>name.startsWith("terroir:pos"))).toEqual([]);expect(localStorage.getItem(key)).toBe(raw);
  answer=allowed;await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
  expect(container.textContent).toContain(LABEL);expect(labels()).toContain("Check and send the sales record again");
 });
 it("does not hold the person on the screen for a kept record that can't be read",async()=>{
  localStorage.setItem(key,"corrupt");answer=denied;await mount();
  expect(labels()).not.toContain("Try saving sales edits again");expect(leaves()).toBe(true);expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("lets go of a kept send on screen when a later read says access has ended",async()=>{
  keepSend();const raw=localStorage.getItem(key);await mount();expect(container.textContent).toContain(LABEL);
  answer=denied;await click("Show older sales");
  expect(container.textContent).toContain("Nothing was read");expect(container.textContent).not.toContain(LABEL);expect(labels()).not.toContain("Check and send the sales record again");expect(localStorage.getItem(key)).toBe(raw);
 });
 it("lets go of an edit that was never saved when a later read says access has ended",async()=>{
  await mount();await click("Enter a sale by hand");
  const write=vi.spyOn(localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await fill("Till record number","Synthetic-77");expect(labels()).toContain("Use what is saved");write.mockRestore();
  answer=denied;await click("Show older sales");
  expect(container.textContent).not.toContain("couldn’t save your last change");expect(labels()).not.toContain("Use what is saved");expect(leaves()).toBe(true);
 });
});
describe("saved sales edits this device can't read",()=>{
 const LEAVE="Leave without sales edits";
 const unloads=()=>window.dispatchEvent(new Event("beforeunload",{cancelable:true}));
 it("lets the person leave after saying so, and keeps the unreadable record exactly as it is",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(leaves()).toBe(false);expect(unloads()).toBe(false);
  const write=vi.spyOn(localStorage,"setItem"),remove=vi.spyOn(localStorage,"removeItem");
  await click("Try saving sales edits again");expect(leaves()).toBe(false);
  await click(LEAVE);expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  expect(container.textContent).toContain("You can leave this screen");expect(labels()).not.toContain("Enter a sale by hand");
  expect(write).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("lets the person leave when the browser's storage can't be opened, and takes edits again once it can",async()=>{
  const read=vi.spyOn(localStorage,"getItem").mockImplementation(()=>{throw new Error("unavailable");});await mount();expect(leaves()).toBe(false);
  await click(LEAVE);expect(leaves()).toBe(true);
  read.mockRestore();await click("Try saving sales edits again");expect(labels()).toContain("Enter a sale by hand");expect(labels()).not.toContain(LEAVE);
 });
 it("warns about a send with no answer before letting the person leave",async()=>{
  keepSend();await mount();localStorage.setItem(key,"corrupt");await click("Check and send the sales record again");
  expect(leaves()).toBe(false);expect(container.textContent).toContain("Check your sales records before you enter it again");
  await click(LEAVE);expect(leaves()).toBe(true);expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("still holds the person for an edit that isn't saved",async()=>{
  await mount();await click("Enter a sale by hand");vi.spyOn(localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await fill("Till record number","Synthetic-78");expect(leaves()).toBe(false);expect(labels()).not.toContain(LEAVE);
 });
});
/** Whether the workspace menu may leave this screen. */
function leaves(){return window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}));}
