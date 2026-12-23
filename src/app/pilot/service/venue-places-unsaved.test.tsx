import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {StockWorkspaceLoader} from "./stock-workspace";
import {VenuePlacesPanel} from "./venue-places-panel";
import {user,scope,id,workspace,bottle,createRequest} from "@/domains/custody/venue-place.fixtures.test-helper";
import {locatedBottleSchema} from "@/domains/custody/stock-read";
import {readVenuePlaceRecovery,venuePlaceRecoveryKey} from "@/domains/custody/venue-place-recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
const selected=locatedBottleSchema.parse({bottle,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:bottle.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}});
let root:Root,container:HTMLDivElement;const committed=vi.fn();
beforeEach(()=>{localStorage.clear();committed.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function until(condition:()=>boolean){const deadline=Date.now()+10_000;while(Date.now()<deadline){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("did not settle");}
const buttons=()=>[...container.querySelectorAll<HTMLButtonElement>("button")];
const find=(text:string)=>buttons().find(node=>node.textContent?.trim()===text);
async function click(text:string){const b=find(text);if(!b)throw new Error(`Missing ${text}`);await act(async()=>b.click());}
function field(label:string){const node=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`);if(!node)throw new Error(`Missing ${label}`);return node;}
async function fill(label:string,value:string){const node=field(label);await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(node,value);node.dispatchEvent(new Event("input",{bubbles:true}));});}
const navigationBlocked=()=>{const event=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(event);return event.defaultPrevented;};
/** Makes every browser-storage write fail until `heal` is called. */
function fillStorage(){const backing=window.localStorage;let full=true;vi.spyOn(window,"localStorage","get").mockReturnValue({get length(){return backing.length;},clear:backing.clear.bind(backing),key:backing.key.bind(backing),getItem:backing.getItem.bind(backing),setItem:(k:string,v:string)=>{if(full)throw new Error("quota");backing.setItem(k,v);},removeItem:backing.removeItem.bind(backing)});return()=>{full=false;};}
async function open(){vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>));await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));}
const recheck=()=>act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
const reachable=(text:string)=>{const b=find(text);return!!b&&!b.closest("[hidden],[inert]");};
const DISCARD="Discard the unsaved place edit";
describe("a room name typed when storage is full",()=>{
 it("can be saved again once storage has room, without losing the text",async()=>{
  await open();const heal=fillStorage();await fill("Place name","Back cellar");expect(container.textContent).toContain("This device couldn’t save the edit");
  heal();await click("Try saving this edit again");
  expect(container.textContent).not.toContain("This device couldn’t save the edit");expect(field("Place name").value).toBe("Back cellar");expect(field("Place name").disabled).toBe(false);expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("Back cellar");expect(find("Try saving this edit again")).toBeUndefined();
 });
 it("keeps saying so when storage is still full, and still offers both actions",async()=>{
  await open();fillStorage();await fill("Place name","Back cellar");await click("Try saving this edit again");
  expect(container.textContent).toContain("This device couldn’t save the edit");expect(field("Place name").value).toBe("Back cellar");expect(find("Discard this edit")).toBeDefined();
 });
 it("can be discarded, which frees the page and leaves the saved state alone",async()=>{
  await open();fillStorage();await fill("Place name","Back cellar");expect(navigationBlocked()).toBe(true);
  const unload=new Event("beforeunload",{cancelable:true});window.dispatchEvent(unload);expect(unload.defaultPrevented).toBe(true);
  await click("Discard this edit");await until(()=>field("Place name").value==="");
  expect(container.textContent).not.toContain("This device couldn’t save the edit");expect(navigationBlocked()).toBe(false);expect(field("Place name").disabled).toBe(false);expect(find("Discard this edit")).toBeUndefined();expect(committed).not.toHaveBeenCalled();
 });
 it("puts the focus on the form once it is saved or discarded",async()=>{
  await open();const heal=fillStorage();
  for(const press of["Discard this edit","Try saving this edit again"]){await fill("Place name","Back cellar");if(press.startsWith("Try"))heal();find(press)!.focus();await click(press);expect(document.activeElement).not.toBe(document.body);expect(document.activeElement?.contains(field("Place name"))).toBe(true);}
 });
 it("can be discarded while the check of this part fails, with the focus on the result",async()=>{
  await open();fillStorage();await fill("Place name","Back cellar");vi.stubGlobal("fetch",vi.fn(async()=>Response.json({},{status:503})));await recheck();await until(()=>!!find("Retry feature access"));
  expect(navigationBlocked()).toBe(true);expect(reachable(DISCARD)).toBe(true);
  await click(DISCARD);await click("Yes, discard the edit");expect(navigationBlocked()).toBe(false);expect(document.activeElement?.textContent).toBe("The unsaved place edit was discarded.");
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await click("Retry feature access");await until(()=>!field("Place name").closest("[hidden]"));
  expect(field("Place name").value).toBe("");expect(container.textContent).not.toContain("was discarded");
 });
 it("can be discarded while the stock check hides the whole screen",async()=>{
  let status=200;const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock,{status}):Response.json(workspace)));
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=><VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>}</StockWorkspaceLoader>));
  await until(()=>!!find("Places and moving bottles"));await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  fillStorage();await fill("Place name","Back cellar");status=503;await recheck();await until(()=>reachable(DISCARD));
  await click(DISCARD);await click("Yes, discard the edit");expect(navigationBlocked()).toBe(false);expect(document.activeElement?.textContent).toContain("was discarded");
 });
 it("shows what another tab saved meanwhile after it is discarded",async()=>{
  await open();const heal=fillStorage();await fill("Place name","Back cellar");heal();const now=readVenuePlaceRecovery(user,scope),other=JSON.stringify({...now,draft:{...now.draft,name:"Other tab work"}});
  localStorage.setItem(venuePlaceRecoveryKey(user,scope),other);await click("Discard this edit");
  expect(field("Place name").value).toBe("Other tab work");expect(localStorage.getItem(venuePlaceRecoveryKey(user,scope))).toBe(other);
 });
 it("keeps a copy of another tab's draft that was only read while hidden",async()=>{
  await open();const now=readVenuePlaceRecovery(user,scope),other=JSON.stringify({...now,draft:{...now.draft,name:"Other tab work"}}),stored=venuePlaceRecoveryKey(user,scope);
  localStorage.setItem(stored,other);await fill("Place name","Back cellar");vi.stubGlobal("fetch",vi.fn(async()=>Response.json({},{status:503})));await recheck();await until(()=>reachable(DISCARD));
  await click(DISCARD);await click("Yes, discard the edit");await until(()=>field("Place name").value==="Other tab work");
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({...workspace,permissions:{managePlaces:false,placeSealed:false}})));await click("Retry feature access");await until(()=>!!find("Set this place change aside"));
  await click("Set this place change aside");await click("Yes, set it aside");
  expect(Object.keys(localStorage).filter(k=>k.startsWith(`${stored}:set-aside:`)).map(k=>localStorage.getItem(k))).toEqual([other]);
 });
 it("finds a kept change that was altered when an unsaved edit is discarded",async()=>{
  await open();const now=readVenuePlaceRecovery(user,scope),stored=venuePlaceRecoveryKey(user,scope);
  localStorage.setItem(stored,JSON.stringify({...now,journal:{request:createRequest,requestSha256:"0".repeat(64),status:"uncertain"}}));
  await fill("Place name","Back cellar");await click("Discard this edit");await until(()=>container.textContent?.includes("can’t be read")===true);
  expect(find("Check and send the place change again")).toBeUndefined();expect(find("Set this place change aside")).toBeDefined();
 });
 it("doesn't hold the person for a saved draft while a failed check hides it",async()=>{
  await open();await fill("Place name","Back cellar");expect(navigationBlocked()).toBe(true);
  vi.stubGlobal("fetch",vi.fn(async()=>Response.json({},{status:503})));await recheck();await until(()=>!!find("Retry feature access"));
  expect(navigationBlocked()).toBe(false);expect(find(DISCARD)).toBeUndefined();expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("Back cellar");
 });
});
