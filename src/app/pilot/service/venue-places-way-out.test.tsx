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
  expect(container.textContent).toContain("A place change is still open");expect(localStorage.getItem(recoveryKey)).toBe(raw);
  await click("Set this place change aside");expect(container.textContent).not.toContain("A place change is still open");expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBe(raw);
 });
 it("offers the set-aside when only the permission the sent change needs is gone",async()=>{
  const raw=await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?{...places,permissions:{managePlaces:false,placeSealed:true}}:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();
  await until(()=>!!button("Check and send the place change again"));expect(leaves()).toBe(false);
  await click("Set this place change aside");
  expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBe(raw);expect(container.textContent).not.toContain("A place change is still open");expect(leaves()).toBe(true);
 });
 it.each([["only the needed permission is gone",{managePlaces:false,placeSealed:true}],["all place access is gone",{managePlaces:false,placeSealed:false}]])("leaves a newer change from another window alone when %s",async(_name,permissions)=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?{...places,permissions}:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!button("Set this place change aside"));
  // The other window set the first change aside and sent this one, which has no answer yet.
  localStorage.removeItem(recoveryKey);const s=readVenuePlaceRecovery(user,scope),command={...createRequest.command,name:"Other bin"} as typeof createRequest.command;
  const saved=saveVenuePlaceDraft(s,{...s.draft,name:"Other bin",parentId:id(11),placeKind:"bin"})!;expect(await retainVenuePlace(saved,{...createRequest,command})).not.toBeNull();
  const newer=localStorage.getItem(recoveryKey);
  await click("Set this place change aside");
  expect(localStorage.getItem(recoveryKey)).toBe(newer);expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBeNull();
  expect(container.textContent).toContain("changed in another tab");expect(leaves()).toBe(false);
 });
 it("never takes up a newer change after access is refused, however often it is pressed",async()=>{
  await keepUnanswered();let denied=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?denied?denial():Response.json(places):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!button("Check and send the place change again"));
  denied=true;await visibility();await until(()=>container.textContent?.includes(`New ${createRequest.command.kind==="create"?createRequest.command.placeKind:""}`)===true&&!!button("Set this place change aside"));
  localStorage.removeItem(recoveryKey);const s=readVenuePlaceRecovery(user,scope),saved=saveVenuePlaceDraft(s,{...s.draft,name:"Other bin",parentId:id(11),placeKind:"bin"})!;
  await retainVenuePlace(saved,{...createRequest,command:{...createRequest.command,name:"Other bin"} as typeof createRequest.command});const newer=localStorage.getItem(recoveryKey);expect(newer).toContain("uncertain");
  await click("Set this place change aside");await click("Set this place change aside");
  expect(localStorage.getItem(recoveryKey)).toBe(newer);expect(localStorage.getItem(venuePlaceAsideKey(user,scope))).toBeNull();expect(container.textContent).toContain("reload the page");expect(container.textContent).toContain("A place change is still open");
 });
 it("lets go of Service when another window already cleared the change after access was refused",async()=>{
  await keepUnanswered();let denied=false;
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?denied?denial():Response.json(places):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!button("Check and send the place change again"));
  denied=true;await visibility();await until(()=>!!button("Set this place change aside"));
  localStorage.removeItem(recoveryKey);
  // Anything that redraws Service must not take the button away before it has let go.
  await mountService();expect(button("Set this place change aside")).toBeDefined();await click("Set this place change aside");
  expect(container.textContent).toContain("already cleared in another tab");expect(container.textContent).not.toContain("A place change is still open");expect(button("Set this place change aside")).toBeUndefined();expect(leaves()).toBe(true);
 });
 it("lets go of Service when another window already cleared a change whose permission is gone",async()=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?{...places,permissions:{managePlaces:false,placeSealed:true}}:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!button("Set this place change aside"));
  localStorage.removeItem(recoveryKey);await click("Set this place change aside");await until(()=>!button("Set this place change aside")&&button("Refresh places")?.disabled===false);
  expect(container.textContent).not.toContain("A place change is still open");expect(leaves()).toBe(true);
 });
 it("offers no set-aside while the sent change can still be sent",async()=>{
  await keepUnanswered();
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?{...places,permissions:{managePlaces:true,placeSealed:false}}:stock)));
  await mountPanel();await act(async()=>{await new Promise(r=>setTimeout(r,30));});await openPlaces();await until(()=>!!button("Check and send the place change again"));
  expect(button("Set this place change aside")).toBeUndefined();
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
 it("shows text the device refused when a check answers without place permissions, and holds Service until it is dropped",async()=>{
  let gone=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?gone?{...places,permissions:{managePlaces:false,placeSealed:false}}:places:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  gone=true;await visibility();await until(()=>container.textContent?.includes("You no longer have access")===true);
  const text=container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]');
  expect(text?.value).toContain("Back cellar");expect(text?.closest("[hidden]")).toBeNull();expect(leaves()).toBe(false);
  await click("Discard");expect(container.querySelector('[aria-label="Typed text not saved"]')).toBeNull();expect(leaves()).toBe(true);
 });
 it("brings text the device refused back after a whole new access check took the panel away",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  const full=vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  await act(async()=>{window.dispatchEvent(new CustomEvent("terroir:session-changed"));});
  await until(()=>container.textContent?.includes("Checking your access")!==true||!!button("Places and moving bottles"));
  if(!container.querySelector('[aria-label="Typed text not saved"]'))await openPlaces();
  await until(()=>!!container.querySelector('[aria-label="Typed text not saved"]'));
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')!.value).toContain("Back cellar");expect(leaves()).toBe(false);
  full.mockRestore();await click("Discard");await until(()=>container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])')?.value==="");expect(leaves()).toBe(true);
 });
 it("offers the set-aside when a refresh is refused after an earlier check allowed it, also once a later try failed",async()=>{
  let answer:"ok"|"denied"|"down"="ok";
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?answer==="ok"?Response.json(places):answer==="denied"?denial():new Response("down",{status:503}):Response.json(stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));await type("Place name","Back cellar");
  // The check's yes stays with the panel while its own next read is refused.
  await visibility();await until(()=>button("Refresh places")?.disabled===false);
  answer="denied";await click("Refresh places");await until(()=>!!button("Set this place change aside"));
  answer="down";await click("Load places again");await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  await click("Set this place change aside");expect(readVenuePlaceRecovery(user,scope).draft.name).toBe("");expect(leaves()).toBe(true);
 });
 it("reads places again when the first read failed beside a change that is still unanswered",async()=>{
  await keepUnanswered();let down=true;
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?down?new Response("down",{status:503}):Response.json(places):Response.json(stock)));
  await mountPanel();await act(async()=>{await new Promise(r=>setTimeout(r,30));});await openPlaces();await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  down=false;await click("Load places again");await until(()=>button("Check and send the place change again")?.disabled===false);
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
 it("lets places be refreshed after a discard whose reload failed",async()=>{
  let fail=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?fail?new Response("down",{status:503}):Response.json(places):Response.json(stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");
  fail=true;await click("Discard");await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  fail=false;await until(()=>button("Refresh places")?.disabled===false||button("Load places again")?.disabled===false);
  await click(button("Refresh places")?"Refresh places":"Load places again");
  await until(()=>!!container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])'));
 });
 it("lets go of Service when places can’t load and nothing is kept, also after a discard",async()=>{
  let fail=false;vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?fail?new Response("down",{status:503}):Response.json(places):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});await type("Place name","Back cellar");expect(leaves()).toBe(false);
  fail=true;await click("Discard");await until(()=>container.textContent?.includes("Places couldn’t load")===true);
  expect(leaves()).toBe(true);expect(container.textContent).not.toContain("A place change is still open");
 });
 it("hides Copy when there is no text to copy and shows both fields when there are two",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountPanel();await openPlaces();await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await act(async()=>{const select=container.querySelector<HTMLSelectElement>('[aria-label="Place kind"]')!;Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value")!.set!.call(select,"bin");select.dispatchEvent(new Event("change",{bubbles:true}));});
  expect(container.querySelector('[aria-label="Text this device couldn’t save"]')).not.toBeNull();expect(button("Copy")).toBeUndefined();expect(button("Discard")).toBeDefined();
 });
});
