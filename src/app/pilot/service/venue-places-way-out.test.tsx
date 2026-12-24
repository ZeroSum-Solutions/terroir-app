import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {ServiceClient} from "./service-client";
import {requestWorkspaceNavigation} from "@/lib/pilot/navigation-events";
import {retainVenuePlace,readVenuePlaceRecovery,saveVenuePlaceDraft} from "@/domains/custody/venue-place-recovery";
import {workspace as places,user,scope,bottle,id,createRequest} from "@/domains/custody/venue-place.fixtures.test-helper";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root,container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function click(text:string){const node=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);if(!node)throw new Error(`Missing ${text}`);await act(async()=>node.click());}
async function until(test:()=>boolean){for(let n=0;n<200;n++){if(test())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("did not settle");}
const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},lots:[],bottles:[{bottle,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:bottle.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}}]};
const mountService=()=>act(async()=>root.render(<ServiceClient initialScope={{businessId:scope.tenantId,venueId:scope.venueId}}/>));
const leaves=()=>{let allowed=true;act(()=>{allowed=requestWorkspaceNavigation("/pilot/count");});return allowed;};
function type(label:string,value:string){const input=container.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;return act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,value);input.dispatchEvent(new Event("input",{bubbles:true}));});}

describe("ways out of a stuck place change in Service",()=>{
 it("lets pours resume when the places read says access is gone, with the unanswered change kept",async()=>{
  const s=readVenuePlaceRecovery(user,scope),saved=saveVenuePlaceDraft(s,{...s.draft,name:"Bin",parentId:id(11),placeKind:"bin"})!;await retainVenuePlace(saved,createRequest);
  const raw=localStorage.getItem(Object.keys(localStorage).find(k=>k.includes("venue-places"))!);
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/places")?new Response("Venue places are unavailable.",{status:403}):Response.json(stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);
  expect(container.textContent).toContain("A place change is still open");expect(leaves()).toBe(false);
  await click("Places and moving bottles");
  await until(()=>container.textContent?.includes("You no longer have access")===true);
  expect(container.textContent).not.toContain("A place change is still open");expect(leaves()).toBe(true);
  expect(localStorage.getItem(Object.keys(localStorage).find(k=>k.includes("venue-places"))!)).toBe(raw);
 });
 it("shows a room name that a full device refused, with Copy and Discard, and lets it go",async()=>{
  vi.stubGlobal("fetch",vi.fn(async(url:string)=>Response.json(url.startsWith("/api/pilot/places")?places:stock)));
  await mountService();await until(()=>container.textContent?.includes("Places and moving bottles")===true);
  await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place name"]'));
  const full=vi.spyOn(window.localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
  await type("Place name","Back cellar");
  expect(container.querySelector<HTMLTextAreaElement>('[aria-label="Typed text not saved"]')?.value).toContain("Back cellar");
  expect(leaves()).toBe(false);
  await click("Copy");await click("Discard");
  await until(()=>!!container.querySelector<HTMLInputElement>('[aria-label="Place name"]:not([disabled])'));
  expect(container.querySelector<HTMLInputElement>('[aria-label="Place name"]')!.value).toBe("");
  expect(container.querySelector('[aria-label="Typed text not saved"]')).toBeNull();expect(leaves()).toBe(true);full.mockRestore();
 });
});
