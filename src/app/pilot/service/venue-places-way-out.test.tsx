import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {ServiceClient} from "./service-client";
import {VenuePlacesPanel} from "./venue-places-panel";
import {requestWorkspaceNavigation} from "@/lib/pilot/navigation-events";
import {retainVenuePlace,readVenuePlaceRecovery,saveVenuePlaceDraft,venuePlaceRecoveryKey,venuePlaceAsideKey} from "@/domains/custody/venue-place-recovery";
import {workspace as places,user,scope,bottle,id,createRequest} from "@/domains/custody/venue-place.fixtures.test-helper";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root,container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
const button=(text:string)=>[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);
async function click(text:string){const node=button(text);if(!node)throw new Error(`Missing ${text}`);await act(async()=>node.click());}
async function until(test:()=>boolean){for(let n=0;n<200;n++){if(test())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("did not settle");}
const open={...bottle,status:"open" as const,remainingMl:500};
const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},lots:[],bottles:[{bottle:open,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:open.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}}]};
const mountService=()=>act(async()=>root.render(<ServiceClient initialScope={{businessId:scope.tenantId,venueId:scope.venueId}}/>));
const mountPanel=()=>act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={null} locked={false} onCommitted={()=>{}}/>));
const leaves=()=>{let allowed=true;act(()=>{allowed=requestWorkspaceNavigation("/pilot/count");});return allowed;};
const denial=()=>Response.json({code:"venue_places_denied",message:"Venue places are unavailable."},{status:403});
const recoveryKey=venuePlaceRecoveryKey(user,scope);
async function type(label:string,value:string){const input=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value);input.dispatchEvent(new Event("input",{bubbles:true}));});}
async function keepUnanswered(){const s=readVenuePlaceRecovery(user,scope),saved=saveVenuePlaceDraft(s,{...s.draft,name:"Bin",parentId:id(11),placeKind:"bin"})!;await retainVenuePlace(saved,createRequest);return localStorage.getItem(recoveryKey)!;}
const posts=(fetcher:unknown)=>vi.mocked(fetcher as typeof fetch).mock.calls.filter(([,init])=>init?.method==="POST");
const visibility=()=>act(async()=>{window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}}));});
async function openPlaces(){await click("Places and moving bottles");}
async function pour(){await act(async()=>container.querySelector<HTMLButtonElement>(`[data-bottle-id="${open.bottleId}"] [data-bottle-action="pour"]`)!.click());const amount=container.querySelector<HTMLInputElement>('form input[inputmode="numeric"]')!;await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(amount,"125");amount.dispatchEvent(new Event("input",{bubbles:true}));});await click("Record pour");}

describe("ways out of a stuck place change in Service",()=>{
 it("sets an unanswered change aside when place access is gone, so a pour can be recorded",async()=>{
  const raw=await keepUnanswered(),f=vi.fn(async(url:string,init?:RequestInit)=>url.startsWith("/api/pilot/places")?denial():init?.method==="POST"?new Response("no",{status:503}):Response.json(stock));vi.stubGlobal("fetch",f);
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);
  expect(container.textContent).toContain("A place change is still open");expect(leaves()).toBe(false);
  await openPlaces();await until(()=>!!button("Set this place change aside"));
  // Still holding the change: nothing was dropped by the refusal alone.
  expect(leaves()).toBe(false);expect(localStorage.getItem(recoveryKey)).toBe(raw);
  await click("Set this place change aside");
  expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBe(raw);expect(readVenuePlaceRecovery(user,scope).journal).toBeNull();
  expect(container.textContent).not.toContain("A place change is still open");expect(leaves()).toBe(true);
  await pour();await until(()=>posts(f).length>0);
  expect(container.textContent).not.toContain("another tab");expect(posts(f).some(([url])=>!String(url).startsWith("/api/pilot/places"))).toBe(true);
 });
 it("treats a places read that comes back with no place permission as denied on first open",async()=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?{...places,permissions:{managePlaces:false,placeSealed:false}}:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();
  await until(()=>!!button("Set this place change aside"));expect(leaves()).toBe(false);
  await click("Set this place change aside");expect(leaves()).toBe(true);
 });
 it("does not call a refusal without the denial code a lost permission",async()=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?Response.json({message:"Venue access changed. Reload the original venue."},{status:403}):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();
  await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  expect(button("Set this place change aside")).toBeUndefined();expect(leaves()).toBe(false);
 });
 it("keeps the denial when the places panel is closed and opened again",async()=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?denial():Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();
  await until(()=>!!button("Set this place change aside"));
  await openPlaces();await act(async()=>{await new Promise(r=>setTimeout(r,30));});
  expect(leaves()).toBe(false);await openPlaces();await until(()=>!!button("Set this place change aside"));expect(leaves()).toBe(false);
 });
 it("offers the set-aside when a later access check refuses and the panel goes away",async()=>{
  const raw=await keepUnanswered();let denied=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?denied?denial():Response.json(places):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();
  await until(()=>!!button("Check and send the place change again"));
  denied=true;await visibility();await until(()=>!!button("Set this place change aside"));
  expect(leaves()).toBe(false);expect(localStorage.getItem(recoveryKey)).toBe(raw);
  await click("Set this place change aside");expect(leaves()).toBe(true);expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBe(raw);
 });
 it("keeps room text the device refused when a later check is refused for a reason other than lost access",async()=>{
  let changed=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?changed?Response.json({message:"Venue access changed. Reload the original venue."},{status:403}):Response.json(places):Response.json(stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  changed=true;await visibility();
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')?.value).toContain("Back cellar");
  expect(container.textContent).not.toContain("You no longer have access");
 });
 it("keeps room text the device refused even when the check says access is lost, until it is discarded",async()=>{
  let gone=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?gone?denial():Response.json(places):Response.json(stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  gone=true;await visibility();
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')?.value).toContain("Back cellar");
 });
 it("shows a room name that a full device refused, with Copy and Discard, and lets it go",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);
  await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  const full=vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await type("Place name","Back cellar");
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')?.value).toContain("Back cellar");
  expect(leaves()).toBe(false);
  await click("Copy");await click("Discard");
  await until(()=>!!container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])'));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Place name"]')!.value).toBe("");
  expect(container.querySelector('[aria-label="Typed text not saved"]')).toBeNull();expect(leaves()).toBe(true);full.mockRestore();
 });
 it("keeps the unsaved text and Discard reachable when the session changes underneath it",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  await act(async()=>{window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"sign-in"}}));});
  await act(async()=>{await new Promise(r=>setTimeout(r,30));});
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')?.value).toContain("Back cellar");
  await click("Discard");await until(()=>!!container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])'));
 });
 it("lets places be refreshed after a discard whose reload failed",async()=>{
  let fail=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?fail?new Response("down",{status:503}):Response.json(places):Response.json(stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  fail=true;await click("Discard");await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  fail=false;await until(()=>button("Refresh places")?.disabled===false||button("Load places again")?.disabled===false);
  await click(button("Refresh places")?"Refresh places":"Load places again");
  await until(()=>!!container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])'));
 });
 it("hides Copy when there is no text to copy and shows both fields when there are two",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await act(async()=>{const select=container.querySelector<HTMLSelectElement>('[aria-label="Place kind"]')!;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value")!.set!.call(select,"bin");select.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(container.querySelector('[aria-label="Text this device couldn’t save"]')).not.toBeNull();expect(button("Copy")).toBeUndefined();expect(button("Discard")).toBeDefined();
 });
});
