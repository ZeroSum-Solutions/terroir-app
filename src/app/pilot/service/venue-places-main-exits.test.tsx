import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {VenuePlacesPanel} from "./venue-places-panel";
import {ServiceClient} from "./service-client";
import {user,scope,id,workspace,bottle as placeBottle} from "@/domains/custody/venue-place.fixtures.test-helper";
import {venuePlaceRecoveryKey,readVenuePlaceRecovery} from "@/domains/custody/venue-place-recovery";
import {bottle,id as stockId,scope as stockScope} from "@/domains/custody/fixtures.test-helper";
import {locatedBottleSchema,type StockWorkspace} from "@/domains/custody/stock-read";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
// Two ways out that the place change screen already gives, kept under test so a rebuild cannot take them away.
let root:Root,container:HTMLDivElement;
beforeEach(()=>{localStorage.clear();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
const button=(text:string)=>[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);
async function click(text:string){const node=button(text);if(!node)throw new Error(`Missing ${text}`);await act(async()=>node.click());}
async function until(test:()=>boolean){for(let n=0;n<300;n++){if(test())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("did not settle");}
async function fill(label:string,value:string){const node=container.querySelector<HTMLInputElement|HTMLSelectElement>(`[aria-label="${label}"]`)!,proto=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(proto,"value")!.set!.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}

describe("exits the place change screen keeps",()=>{
 it("gives retry back after a tab switch while a place change send is still unanswered",async()=>{
  const fetcher=vi.fn((_url:string,init?:RequestInit)=>init?.method==="POST"?new Promise<Response>(()=>{}):Promise.resolve(Response.json(workspace))),sent=()=>fetcher.mock.calls.filter(([,init])=>init?.method==="POST").map(([,init])=>String(init?.body));vi.stubGlobal("fetch",fetcher);
  const selected=locatedBottleSchema.parse({bottle:placeBottle,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:placeBottle.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}});
  await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={()=>{}}/>));
  await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));
  await fill("Parent place",id(11));await fill("Place kind","bin");await fill("Parent place",id(11));await fill("Place name","New bin");await act(async()=>container.querySelector<HTMLInputElement>('[aria-label="I checked this place change"]')!.click());
  await click("Add place");await until(()=>readVenuePlaceRecovery(user,scope).journal?.status==="uncertain");await until(()=>sent().length===1);
  await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
  await until(()=>button("Check and send the place change again")?.disabled===false);
  const leave=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(leave);
  expect(leave.defaultPrevented).toBe(true);expect(button("Refresh places")?.disabled).toBe(true);expect(readVenuePlaceRecovery(user,scope).journal?.status).toBe("uncertain");
  await click("Check and send the place change again");await until(()=>sent().length===2);expect(sent()[1]).toBe(sent()[0]);
 });
 it("lets a refused bottle setup be discarded when the place record is unreadable",async()=>{
  const identity={wineId:bottle.wineId,packageId:stockId(16),producerName:"Producer",wineName:"Wine",vintageKind:"year" as const,vintageYear:2021,volumeMl:bottle.capturedCapacityMl};
  const stock=(count:number|null):StockWorkspace=>({actorUserId:stockId(90),scope:stockScope,context:{businessName:"Business A",venueName:"Venue A"},bottles:[{bottle,custodyLocationId:stockId(15),locationLabel:"Bin A5",identity}],lots:count===null?[]:[{lotId:stockId(40),tenantId:stockScope.tenantId,venueId:stockScope.venueId,custodyLocationId:stockId(15),locationLabel:"Bin A5",packageVolumeMl:bottle.capturedCapacityMl,packageCount:count,materializedCount:0,identity}]});
  vi.spyOn(window,"matchMedia").mockReturnValue({matches:false,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});
  let asked=false;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(stock(asked?null:2));asked=true;return Response.json({code:"PHYSICAL_LOT_UNAVAILABLE"},{status:409});}));
  const open=()=>act(async()=>root.render(<ServiceClient initialScope={{businessId:stockScope.tenantId,venueId:stockScope.venueId}}/>));
  await open();await until(()=>!!button("Set up 2 bottles"));await click("Set up 2 bottles");
  await until(()=>button("Discard and reload stock")?.disabled===false);
  // Later the place record is damaged: the refusal must still be dischargeable.
  await act(async()=>root.unmount());root=createRoot(container);localStorage.setItem(venuePlaceRecoveryKey(stockId(90),stockScope),"{not a record");
  await open();await until(()=>!!button("Discard and reload stock"));
  await act(async()=>{await new Promise(r=>setTimeout(r,200));});
  await until(()=>button("Discard and reload stock")?.disabled===false);
  await click("Discard and reload stock");
  await until(()=>container.querySelector<HTMLButtonElement>(`[data-bottle-id="${bottle.bottleId}"] [data-bottle-action="pour"]`)?.disabled===false);
 });
});
