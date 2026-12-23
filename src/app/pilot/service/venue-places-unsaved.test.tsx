import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {VenuePlacesPanel} from "./venue-places-panel";
import {user,scope,id,workspace,bottle} from "@/domains/custody/venue-place.fixtures.test-helper";
import {locatedBottleSchema} from "@/domains/custody/stock-read";
import {readVenuePlaceRecovery} from "@/domains/custody/venue-place-recovery";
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
});
