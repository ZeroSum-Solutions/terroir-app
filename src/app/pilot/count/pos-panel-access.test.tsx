import { act,createElement,type ReactNode } from "react";
import { createRoot,type Root } from "react-dom/client";
import { beforeEach,afterEach,describe,it,expect,vi } from "vitest";
import { PosPanel } from "./pos-panel";
import { SALES_REFUSED } from "./pos-api";
import { StockWorkspaceLoader } from "../service/stock-workspace";
import { shortRef } from "../service/service-words";
import { actorUserId,scope,workspace,observe,observation } from "@/domains/pilot/pos/fixtures.test-helper";
import { MAY_BE_SENT } from "./pos-saved-edits";
import { STOCK_TOO_LARGE_MESSAGE } from "@/domains/custody/stock-read";
import { beginPosOperation,emptyPosDraft,posKey } from "@/domains/pilot/pos/recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root;let container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
/** The test storage keeps a spy's behaviour after restoreAllMocks, so each is put back by hand. */
const spied:{mockRestore():void}[]=[];
function onStorage(method:"getItem"|"setItem"|"removeItem"){const spy=vi.spyOn(localStorage,method);spied.push(spy);return spy;}
afterEach(async()=>{for(const spy of spied.splice(0))spy.mockRestore();await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
const values=()=>[...container.querySelectorAll("input")].map(node=>node.value);
const labels=()=>[...container.querySelectorAll("button")].map(b=>b.textContent?.trim());
async function click(label:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===label);if(!b)throw new Error(`Missing ${label}`);await act(async()=>b.click());}
async function fill(label:string,value:string){const e=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(e,value);e.dispatchEvent(new Event("input",{bubbles:true}));});}
async function mount(){await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));await click("Sales records");}
const key=posKey(actorUserId,scope);
const denied={actorUserId,scope,permission:false,packages:[],observations:[],events:[],links:[]};
const allowed={...workspace,period:{from:"2026-11-07T17:00:00.000Z",to:"2026-12-22T17:00:00.000Z",latest:true,shortened:false}};
const LABEL="Synthetic kept sale";
const keepSend=()=>beginPosOperation({actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:LABEL,status:"uncertain"}},null);
let answer:unknown;let status=200;
beforeEach(()=>{answer=allowed;status=200;vi.stubGlobal("fetch",vi.fn(async()=>Response.json(answer,{status})));});

describe("saved sales details without permission for sales records",()=>{
 it("neither reads nor shows them, keeps them as they are, and shows them again once access is back",async()=>{
  keepSend();const raw=localStorage.getItem(key);expect(raw).toContain(LABEL);
  answer=denied;const read=onStorage("getItem");await mount();
  expect(container.textContent).toContain(SALES_REFUSED);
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
  answer=denied;const read=onStorage("getItem");await click("Show older sales");
  expect(read.mock.calls.filter(([name])=>name.startsWith("terroir:pos"))).toEqual([]);expect(container.textContent).toContain(SALES_REFUSED);expect(container.textContent).not.toContain(LABEL);expect(labels()).not.toContain("Check and send the sales record again");expect(localStorage.getItem(key)).toBe(raw);
 });
 it("lets go of an edit that was never saved when a later read says access has ended",async()=>{
  await mount();await click("Enter a sale by hand");
  const write=onStorage("setItem").mockImplementation(()=>{throw new Error("full");});
  await fill("Till record number","Synthetic-77");expect(labels()).toContain("Use what is saved");write.mockRestore();
  answer=denied;await click("Show older sales");
  expect(container.textContent).not.toContain("couldn’t save your last change");expect(labels()).not.toContain("Use what is saved");expect(leaves()).toBe(true);
 });
});
describe("an access check that passes before the panel has read anything itself",()=>{
 it.each(["visibility","signed-in"])("shows and reads nothing on opening until the panel's own read answers (%s)",async reason=>{
  keepSend();await act(async()=>root.render(<PosPanel actorUserId={actorUserId} scope={scope}/>));
  await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason}})));
  let reply!:(response:Response)=>void;vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(done=>{reply=done;})));
  const read=onStorage("getItem"),kept=()=>read.mock.calls.filter(([name])=>name.startsWith("terroir:pos"));
  const nothing=()=>{expect(container.textContent).not.toContain(observation.sourceEventId);expect(container.textContent).not.toContain(LABEL);expect(kept()).toEqual([]);};
  await click("Sales records");nothing();
  await act(async()=>reply(Response.json({},{status:503})));nothing();expect(labels()).toContain("Try loading sales records again");
 });
 it("says nothing about a list when a reload without permission fails",async()=>{
  answer=denied;await mount();for(const words of ["Your sign-in, venue or access may have changed.","Check earlier sales before you enter one again."])expect(container.textContent).toContain(words);expect(container.textContent).not.toContain("Nothing was read");
  let calls=0;vi.stubGlobal("fetch",vi.fn(async()=>calls++?Response.json({},{status:503}):Response.json(allowed)));await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
  expect(container.textContent).toContain(SALES_REFUSED);expect(labels()).toContain("Try loading sales records again");expect(container.textContent).not.toContain("list below");
 });
});
describe("saved sales edits this device can't read",()=>{
 const LEAVE="Leave without sales edits",WARNING="may include a sale that was already sent. Check your sales records",DROP="Drop my last change";
 const back=()=>act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 const breaks=()=>{const fail=()=>{throw new Error("unavailable");};return[onStorage("getItem").mockImplementation(fail),onStorage("setItem").mockImplementation(fail)];};
 const unloads=()=>window.dispatchEvent(new Event("beforeunload",{cancelable:true}));
 it("lets the person leave after saying so, and keeps the unreadable record exactly as it is",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(leaves()).toBe(false);expect(unloads()).toBe(false);
  const write=onStorage("setItem"),remove=onStorage("removeItem");
  await click("Try saving sales edits again");expect(leaves()).toBe(false);
  await click(LEAVE);expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  expect(container.textContent).toContain("Sales edits no longer keep you on this page.");expect(container.textContent).not.toContain("You can leave");expect(labels()).not.toContain("Enter a sale by hand");
  expect(write).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("lets the person leave when the browser's storage can't be opened, and takes edits again once it can",async()=>{
  const read=onStorage("getItem").mockImplementation(()=>{throw new Error("unavailable");});await mount();expect(leaves()).toBe(false);
  await click(LEAVE);expect(leaves()).toBe(true);
  read.mockRestore();await click("Try saving sales edits again");expect(labels()).toContain("Enter a sale by hand");expect(labels()).not.toContain(LEAVE);
 });
 it.each(["Try saving sales edits again","Show older sales","access ends"])("holds the person again when storage breaks once more after leaving was chosen (%s)",async recovery=>{
  localStorage.setItem(key,"corrupt");await mount();await click(LEAVE);expect(leaves()).toBe(true);
  if(recovery==="access ends"){answer=denied;await click("Show older sales");expect(leaves()).toBe(true);answer=allowed;await back();}
  else{localStorage.removeItem(key);await click(recovery);expect(labels()).not.toContain(LEAVE);localStorage.setItem(key,"corrupt");await click("Show older sales");}
  expect(leaves()).toBe(false);expect(unloads()).toBe(false);expect(labels()).toContain(LEAVE);
 });
 it("doesn't hold the person for an unreadable record while the access check is unanswered, but does for an unsaved edit",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(leaves()).toBe(false);const answered=globalThis.fetch;
  const never=()=>vi.stubGlobal("fetch",vi.fn(()=>new Promise<Response>(()=>{})));never();await back();expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  await act(async()=>root.unmount());root=createRoot(container);localStorage.removeItem(key);vi.stubGlobal("fetch",answered);
  await mount();await click("Enter a sale by hand");onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await fill("Till record number","Synthetic-80");
  never();await back();expect(leaves()).toBe(false);expect(unloads()).toBe(false);
 });
 it("warns about a send with no answer before letting the person leave",async()=>{
  keepSend();await mount();localStorage.setItem(key,"corrupt");await click("Check and send the sales record again");
  expect(leaves()).toBe(false);expect(container.textContent).toContain(WARNING);
  await click(LEAVE);expect(leaves()).toBe(true);expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("warns about a possible send for any record it can't read, also after leaving is chosen",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(container.textContent).toContain(WARNING);await click(LEAVE);expect(container.textContent).toContain(WARNING);
 });
 it("treats a kept send that became empty as unreadable, and offers no new sale",async()=>{
  keepSend();await mount();localStorage.setItem(key,"");await click("Show older sales");
  expect(container.textContent).toContain(WARNING);expect(labels()).toContain(LEAVE);expect(labels()).not.toContain("Enter a sale by hand");expect(localStorage.getItem(key)).toBe("");
 });
 it("keeps that warning when older sales are shown after a send with no answer",async()=>{
  keepSend();await mount();localStorage.setItem(key,"corrupt");await click("Show older sales");
  expect(container.textContent).toContain(WARNING);expect(labels()).toContain(LEAVE);
 });
 it.each([["Use what is saved",false],["Use the details from the other tab",true]] as const)("offers to drop an unsaved edit once \"%s\" can't read the record, and changes nothing kept",async(choice,otherTab)=>{
  await mount();await click("Enter a sale by hand");await fill("Till record number","Synthetic-1");
  if(otherTab){const stored=JSON.parse(localStorage.getItem(key)!);localStorage.setItem(key,JSON.stringify({...stored,draft:{...stored.draft,sourceEventId:"Synthetic-2"}}));}
  const raw=localStorage.getItem(key);let spies=otherTab?[]:breaks();await fill("Till record number","Synthetic-3");if(otherTab)spies=breaks();
  expect(labels()).toContain(choice);expect(labels()).not.toContain(DROP);await click(choice);
  expect(leaves()).toBe(false);expect(container.textContent).toContain("That change may be lost. Dropping it doesn’t change the saved record.");expect(container.textContent).toContain(WARNING);
  spies[0].mockClear();spies[1].mockClear();const remove=onStorage("removeItem");await click(DROP);
  expect(leaves()).toBe(true);expect(unloads()).toBe(true);expect(container.textContent).toContain(WARNING);
  for(const spy of [...spies,remove])expect(spy).not.toHaveBeenCalled();
  for(const spy of spies)spy.mockRestore();expect(localStorage.getItem(key)).toBe(raw);
  await click("Try saving sales edits again");expect(labels()).toContain("Enter a sale by hand");
 });
 it.each([[413,"Use what is saved",false],[503,"Use what is saved",false],[413,"Use the details from the other tab",true],[503,"Use the details from the other tab",true]] as const)("lets the person drop an unsaved edit, reading nothing, when stock answers %i (%s)",async(stockStatus,choice,otherTab)=>{
  let stockAnswer=200;const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stockAnswer===413?{code:"stock_too_large",message:STOCK_TOO_LARGE_MESSAGE,actorUserId,scope}:stock,{status:stockAnswer}):Response.json(allowed)));
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{(_data,refresh)=><><button onClick={refresh}>Count recorded</button><PosPanel actorUserId={actorUserId} scope={scope}/></>}</StockWorkspaceLoader>));
  await click("Sales records");await click("Enter a sale by hand");await fill("Till record number","Synthetic-1");
  if(otherTab){const stored=JSON.parse(localStorage.getItem(key)!);localStorage.setItem(key,JSON.stringify({...stored,draft:{...stored.draft,sourceEventId:"Synthetic-2"}}));}
  const raw=localStorage.getItem(key),full=otherTab?null:onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await fill("Till record number","Synthetic-3");full?.mockRestore();
  stockAnswer=stockStatus;await(stockStatus===413?back():click("Count recorded"));
  expect([...container.querySelectorAll("button")].find(b=>b.textContent===choice)?.closest("[hidden],[inert]")).toBeNull();expect(leaves()).toBe(false);
  const spies=[onStorage("getItem"),onStorage("setItem"),onStorage("removeItem")];await click(choice);
  expect(leaves()).toBe(false);await click(DROP);expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  for(const spy of spies)expect(spy.mock.calls.filter(([name])=>name.startsWith("terroir:pos:v1"))).toEqual([]);expect(localStorage.getItem(key)).toBe(raw);
 });
 it("doesn't hold the person for an unreadable record while a failed access check hides the way out, and does again after",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(leaves()).toBe(false);
  status=503;await back();expect(labels()).toContain("Retry feature access");expect(leaves()).toBe(true);expect(unloads()).toBe(true);
  status=200;await click("Retry feature access");expect(leaves()).toBe(false);expect(localStorage.getItem(key)).toBe("corrupt");
 });
 it("holds the person for an unsaved edit while a failed access check hides it, and lets them discard it from outside the hidden part",async()=>{
  await mount();await click("Enter a sale by hand");const full=onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await fill("Till record number","Synthetic-79");const raw=localStorage.getItem(key);
  status=503;await back();expect(labels()).toContain("Retry feature access");expect(leaves()).toBe(false);expect(unloads()).toBe(false);
  expect(container.textContent).not.toContain("Synthetic-79");
  const ask=[...container.querySelectorAll("button")].find(b=>b.textContent?.trim()==="Discard the unsent sales edit");expect(ask?.closest("[hidden],[inert]")).toBeNull();
  const spies=[onStorage("getItem"),onStorage("removeItem")];await click("Discard the unsent sales edit");
  expect(leaves()).toBe(false);await click("Cancel");expect(leaves()).toBe(false);expect(labels()).toContain("Discard the unsent sales edit");
  await click("Discard the unsent sales edit");await click("Yes, discard the edit");
  expect(leaves()).toBe(true);expect(unloads()).toBe(true);expect(labels()).not.toContain("Yes, discard the edit");expect(container.textContent).not.toContain("Synthetic-79");
  for(const spy of spies)expect(spy.mock.calls.filter(([name])=>name.startsWith("terroir:pos:v1"))).toEqual([]);full.mockRestore();expect(localStorage.getItem(key)).toBe(raw);
  status=200;await click("Retry feature access");expect(container.textContent).not.toContain("was discarded");expect(values()).not.toContain("Synthetic-79");
  status=503;await back();expect(labels()).toContain("Retry feature access");expect(container.textContent).not.toContain("was discarded");
 });
 it.each([["another tab's record",false],["a record that can't be read",true]] as const)("shows %s, not what was on screen before, when access is back after a discard",async(_what,corrupt)=>{
  await mount();await click("Enter a sale by hand");await fill("Till record number","Synthetic-1");
  const stored=JSON.parse(localStorage.getItem(key)!),other=corrupt?"corrupt":JSON.stringify({...stored,draft:{...stored.draft,sourceEventId:"Synthetic-2"}});localStorage.setItem(key,other);
  await fill("Till record number","Synthetic-3");expect(values()).toContain("Synthetic-3");
  status=503;await back();await click("Discard the unsent sales edit");await click("Yes, discard the edit");expect(values()).not.toContain("Synthetic-3");
  status=200;await click("Retry feature access");expect(localStorage.getItem(key)).toBe(other);expect(values()).not.toContain("Synthetic-3");expect(values()).not.toContain("Synthetic-1");
  if(corrupt){expect(leaves()).toBe(false);expect(container.textContent).toContain(WARNING);}else{if(!values().includes("Synthetic-2"))await click("Enter a sale by hand");expect(values()).toContain("Synthetic-2");}
 });
 it("keeps the focus on the question while the stock check ends before the sales check",async()=>{
  let stockAnswer=200,posAnswer=200;const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock,{status:stockAnswer}):Response.json(allowed,{status:posAnswer})));
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=><PosPanel actorUserId={actorUserId} scope={scope}/>}</StockWorkspaceLoader>));
  await click("Sales records");await click("Enter a sale by hand");const full=onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await fill("Till record number","Synthetic-81");
  stockAnswer=503;posAnswer=503;await back();await click("Discard the unsent sales edit");const cancel=document.activeElement;expect(cancel?.textContent).toBe("Cancel");
  const retry=labels().find(label=>/^Check /.test(label??""));expect(retry).toBeDefined();stockAnswer=200;await click(retry!);
  expect(cancel?.isConnected).toBe(true);expect(document.activeElement).toBe(cancel);full.mockRestore();
 });
 it("lets the person discard an unsent edit from outside the stock check that hides the whole screen, and moves the focus to the result",async()=>{
  let stockAnswer=200;const stock={actorUserId,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock,{status:stockAnswer}):Response.json(allowed)));
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=><PosPanel actorUserId={actorUserId} scope={scope}/>}</StockWorkspaceLoader>));
  await click("Sales records");await click("Enter a sale by hand");const full=onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await fill("Till record number","Synthetic-80");
  stockAnswer=503;await back();expect(container.textContent).toContain("Checking your access again");
  const ask=[...container.querySelectorAll("button")].find(b=>b.textContent?.trim()==="Discard the unsent sales edit");expect(ask).toBeDefined();expect(ask?.closest("[hidden],[inert]")).toBeNull();expect(leaves()).toBe(false);
  await click("Discard the unsent sales edit");expect(document.activeElement?.textContent).toBe("Cancel");await click("Cancel");expect(document.activeElement?.textContent).toBe("Discard the unsent sales edit");
  await click("Discard the unsent sales edit");await click("Yes, discard the edit");full.mockRestore();
  expect(leaves()).toBe(true);expect(container.textContent).toContain("The unsent sales edit was discarded");expect(container.contains(document.activeElement)&&document.activeElement?.textContent).toContain("discarded");
 });
 it("still holds the person for an edit that isn't saved",async()=>{
  await mount();await click("Enter a sale by hand");onStorage("setItem").mockImplementation(()=>{throw new Error("full");});
  await fill("Till record number","Synthetic-78");expect(leaves()).toBe(false);expect(labels()).not.toContain(LEAVE);
 });
});
describe("a damaged sales record kept on this device",()=>{
 const ASK="Keep a copy and start a new sales record",YES="Yes, keep a copy and start a new sales record";
 const backups=()=>Object.keys(localStorage).filter(name=>name.startsWith(`${key}:damaged:`));
 it("offers a way out that keeps a copy, then takes new sales edits",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(labels()).toContain(ASK);expect(container.textContent).toContain("The sales record saved on this device is damaged");
  await click(ASK);expect(localStorage.getItem(key)).toBe("corrupt");expect(backups()).toEqual([]);
  await click(YES);expect(backups()).toHaveLength(1);expect(localStorage.getItem(backups()[0])).toBe("corrupt");expect(localStorage.getItem(key)).toBeNull();
  expect(labels()).not.toContain(ASK);expect(labels()).not.toContain("Leave without sales edits");expect(labels()).toContain("Enter a sale by hand");
  await click("Enter a sale by hand");await fill("Till record number","Synthetic-90");expect(JSON.parse(localStorage.getItem(key)!).draft.sourceEventId).toBe("Synthetic-90");expect(leaves()).toBe(true);
 });
 it("can be declined, and then changes nothing",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);const write=onStorage("setItem");await click("Cancel");
  expect(write).not.toHaveBeenCalled();expect(localStorage.getItem(key)).toBe("corrupt");expect(labels()).toContain(ASK);
 });
 it("is not offered when the browser's storage can't be read, which keeps the old words and button",async()=>{
  onStorage("getItem").mockImplementation(()=>{throw new Error("unavailable");});await mount();
  expect(labels()).not.toContain(ASK);expect(labels()).toContain("Try saving sales edits again");expect(container.textContent).toContain("This device can’t save your sales edits, so nothing can be sent.");expect(container.textContent).not.toContain("is damaged");
 });
 it("leaves the record where it was when the copy can't be written",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);
  onStorage("setItem").mockImplementation(()=>{throw new Error("full");});await click(YES);
  expect(localStorage.getItem(key)).toBe("corrupt");expect(backups()).toEqual([]);expect(labels()).toContain(ASK);expect(labels()).toContain("Leave without sales edits");expect(container.textContent).toContain("nothing was changed");
 });
 it("keeps the warning about a sale that may have been sent",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(container.textContent).toContain(MAY_BE_SENT);await click(ASK);await click(YES);expect(container.textContent).toContain("A copy of the damaged sales record is kept on this device");
 });
 it("reads the sales list again after setting a record aside, and keeps the notice",async()=>{
  localStorage.setItem(key,"corrupt");await mount();const calls=()=>vi.mocked(fetch).mock.calls.length;
  await click(ASK);const before=calls();await click(YES);
  expect(calls()).toBeGreaterThan(before);expect(container.textContent).toContain("A copy of the damaged sales record is kept on this device");expect(container.textContent).toContain("Check your sales records");
 });
 it("drops the control and says nothing changed when another tab already fixed the record",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);localStorage.removeItem(key);await click(YES);
  expect(backups()).toEqual([]);expect(container.textContent).toContain("nothing was changed");expect(labels()).not.toContain(ASK);expect(labels()).toContain("Enter a sale by hand");
 });
 it("reads the sales list again when another tab already fixed the record, and keeps the warning until that read works",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);localStorage.removeItem(key);
  const calls=()=>vi.mocked(fetch).mock.calls.length;const before=calls();status=500;await click(YES);
  expect(calls()).toBeGreaterThan(before);expect(container.textContent).toContain("couldn’t be loaded");expect(container.textContent).toContain(MAY_BE_SENT);
  status=200;await click("Try loading sales records again");
  expect(container.textContent).not.toContain(MAY_BE_SENT);expect(labels()).toContain("Enter a sale by hand");
 });
 it("drops the warning at once when the read after another tab's fix works",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);localStorage.removeItem(key);
  const before=vi.mocked(fetch).mock.calls.length;await click(YES);
  expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(before);expect(container.textContent).not.toContain(MAY_BE_SENT);
 });
 it("still offers the way out after the last change is dropped from an unreadable saved record",async()=>{
  await mount();await click("Enter a sale by hand");const write=onStorage("setItem").mockImplementation(()=>{throw new Error("full");});
  await fill("Till record number","Synthetic-91");write.mockRestore();localStorage.setItem(key,"corrupt");await click("Use what is saved");
  expect(labels()).toContain("Drop my last change");await click("Drop my last change");
  expect(labels()).toContain(ASK);
 });
 const entry=()=>container.querySelector<HTMLInputElement>('[aria-label="Till record number"]');
 const fixed={...allowed,observations:[{...observation,sourceEventId:"Register-sale-99"}]};
 const older={...allowed,period:{...allowed.period,latest:false}};
 it("keeps the warning and the lock when the read after setting aside fails, until a read works",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);status=500;await click(YES);
  expect(container.textContent).toContain("couldn’t be loaded");expect(container.textContent).toContain(MAY_BE_SENT);
  await click("Enter a sale by hand");expect(entry()?.disabled).toBe(true);
  status=200;answer=fixed;await click("Try loading sales records again");
  expect(container.textContent).not.toContain(MAY_BE_SENT);expect(container.textContent).toContain("Register-sale-99");expect(entry()?.disabled).toBe(false);
 });
 it("keeps the warning when an older period is read while the latest sales could not be",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);status=500;await click(YES);expect(container.textContent).toContain(MAY_BE_SENT);
  status=200;answer=older;await click("Show older sales");
  expect(container.textContent).toContain(MAY_BE_SENT);
  answer=fixed;await click("Show the latest sales");expect(container.textContent).not.toContain(MAY_BE_SENT);
 });
 it("does not bring the warning back after the read it waited for worked",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);await click(YES);expect(container.textContent).not.toContain(MAY_BE_SENT);
  answer=older;await click("Show older sales");expect(container.textContent).not.toContain(MAY_BE_SENT);
 });
 it("reads the sales again, and shows what the other tab saved, when 'Try saving sales edits again' finds the record fixed",async()=>{
  localStorage.setItem(key,"corrupt");await mount();expect(container.textContent).not.toContain("Register-sale-99");
  localStorage.removeItem(key);answer=fixed;await click("Try saving sales edits again");
  expect(container.textContent).toContain("Register-sale-99");expect(container.textContent).not.toContain(MAY_BE_SENT);
 });
 it("keeps the warning and the lock when that read fails",async()=>{
  localStorage.setItem(key,"corrupt");await mount();localStorage.removeItem(key);status=500;await click("Try saving sales edits again");
  expect(container.textContent).toContain(MAY_BE_SENT);await click("Enter a sale by hand");expect(entry()?.disabled).toBe(true);
 });
 it("says the record was already fixed, not that a copy could not be kept",async()=>{
  localStorage.setItem(key,"corrupt");await mount();await click(ASK);localStorage.removeItem(key);await click(YES);
  expect(container.textContent).toContain("already fixed in another tab");expect(container.textContent).not.toContain("couldn’t keep a copy");
 });
});
/** Whether the workspace menu may leave this screen. */
function leaves(){return window.dispatchEvent(new CustomEvent("terroir:workspace-navigation",{cancelable:true}));}
