import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {StockWorkspaceLoader} from "./stock-workspace";
import {VenuePlacesPanel} from "./venue-places-panel";
import {user,scope,id,workspace,bottle,receipt} from "@/domains/custody/venue-place.fixtures.test-helper";
import {locatedBottleSchema} from "@/domains/custody/stock-read";
import {venuePlaceSha256,readVenuePlaceRecovery,venuePlaceRecoveryKey} from "@/domains/custody/venue-place-recovery";
import type {VenuePlaceRequest} from "@/domains/custody/venue-place-contract";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
const selected=locatedBottleSchema.parse({bottle,custodyLocationId:id(12),locationLabel:"Bin",identity:{wineId:bottle.wineId,packageId:id(23),producerName:"Producer",wineName:"Wine",vintageKind:"non_vintage",vintageYear:null,volumeMl:750}});
let root:Root,container:HTMLDivElement;const committed=vi.fn();
beforeEach(()=>{localStorage.clear();committed.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
// Wall-clock deadline: real crypto.subtle digests run on a shared threadpool, so a fixed tick count (~0.5s) is too tight under load.
async function until(condition:()=>boolean){const deadline=Date.now()+10_000;while(Date.now()<deadline){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("C6 UI did not settle");}
async function click(text:string){const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(node=>node.textContent?.trim()===text);if(!b)throw new Error(`Missing ${text}`);await act(async()=>b.click());}
// "Not confirmed yet" shows before the first send has finished, and until then this button is off and a click does nothing.
async function resend(){const text="Check and send the place change again";await until(()=>[...container.querySelectorAll<HTMLButtonElement>("button")].some(node=>node.textContent?.trim()===text&&!node.disabled));await click(text);}
function field(label:string){const node=container.querySelector<HTMLInputElement|HTMLSelectElement>(`[aria-label="${label}"]`);if(!node)throw new Error(`Missing ${label}`);return node;}
function checkbox(label:string){const node=field(label);if(!(node instanceof HTMLInputElement))throw new Error(`Expected checkbox ${label}`);return node;}
async function fill(label:string,value:string){const node=field(label),prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}
async function mount(selectedValue=selected){await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selectedValue} locked={false} onCommitted={committed}/>));await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"],[aria-label="Last place change"]')||container.textContent?.includes("Places couldn’t load")===true);}
async function create(){await fill("Parent place",id(11));await fill("Place kind","bin");await fill("Parent place",id(11));await fill("Place name","New bin");await act(async()=>field("I checked this place change").click());}
describe("explicit venue places review UI",()=>{
 it("loads read-only, preserves unparsed edits through equivalent scope refresh and guards close/navigation/unload",async()=>{const fetch=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetch);await mount();await fill("Place name"," unparsed ");await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={{...scope}} selected={selected} locked={false} onCommitted={committed}/>));expect(field("Place name").value).toBe(" unparsed ");expect(fetch).toHaveBeenCalledTimes(1);for(const type of ["terroir:workspace-navigation","beforeunload"]){const event=new Event(type,{cancelable:true});window.dispatchEvent(event);expect(event.defaultPrevented).toBe(true);}await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());expect(container.textContent).toContain("Send or clear the place change before closing");expect(field("Place name").value).toBe(" unparsed ");});
 it("keeps duplicate-name IDs distinct and clears confirmation after any edit or hierarchy refresh",async()=>{vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await mount();await create();expect(checkbox("I checked this place change").checked).toBe(true);await fill("Place name","Edited");expect(checkbox("I checked this place change").checked).toBe(false);await act(async()=>field("I checked this place change").click());await click("Refresh places");await until(()=>!checkbox("I checked this place change").checked);expect(container.textContent).toContain(id(12).slice(-6));expect(container.textContent).toContain(id(13).slice(-6));});
 it("says why places can’t be changed while a bottle entry is open, and only then",async()=>{vi.stubGlobal("fetch",vi.fn(async()=>Response.json(workspace)));await mount();const show=(locked:boolean)=>act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={locked} lockedHint="A bottle entry is still open above." onCommitted={committed}/>));await show(true);expect([...container.querySelectorAll('[role="status"]')].some(node=>node.textContent==="A bottle entry is still open above.")).toBe(true);await show(false);expect(container.textContent).not.toContain("A bottle entry is still open above.");});
 it("retains selected bottle snapshot independently of later service selection without any automatic write",async()=>{const fetch=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetch);await mount();await fill("Place action","move");await click("Use this bottle");await fill("Destination place",id(13));await fill("Move reason","Move to service");const changed={...selected,bottle:{...bottle,bottleId:id(99)}};await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={{...scope}} selected={changed} locked={false} onCommitted={committed}/>));expect(container.textContent).toContain(`Moving bottle ${bottle.bottleId.slice(-6)}`);expect(container.textContent).toContain(`bottle ${id(99).slice(-6)}`);expect(readVenuePlaceRecovery(user,scope).draft.bottle?.bottleId).toBe(bottle.bottleId);expect(fetch).toHaveBeenCalledTimes(1);});
 it("retains full original create request across lost acknowledgement and reload, then accepts exact replay",async()=>{const bodies:string[]=[];let lose=true;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(workspace);bodies.push(String(init.body));if(lose)throw new Error("lost");const request=JSON.parse(String(init.body)) as VenuePlaceRequest;return Response.json({actorUserId:user,scope,canonicalRequest:String(init.body),requestSha256:await venuePlaceSha256(String(init.body)),receipt:{...receipt(request),replayed:true}});}));await mount();await create();expect(bodies).toEqual([]);await click("Add place");await until(()=>bodies.length===1&&container.textContent?.includes("Place change not confirmed yet")===true);await act(async()=>root.unmount());root=createRoot(container);lose=false;await mount();await click("Check and send the place change again");await until(()=>container.textContent?.includes("Place change recorded")===true);expect(bodies[1]).toBe(bodies[0]);expect(committed).toHaveBeenCalledTimes(1);expect(container.textContent).toContain("already recorded, so it wasn’t recorded twice");});
 it("blocks corrupted retained digest and unavailable permissions without discarding recovery or writing",async()=>{vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>init?.method==="POST"?Promise.reject(new Error("lost")):Response.json(workspace)));await mount();await create();await click("Add place");await until(()=>readVenuePlaceRecovery(user,scope).journal?.status==="uncertain");const key=venuePlaceRecoveryKey(user,scope),value=JSON.parse(localStorage.getItem(key)!);value.journal.request.command.name="Tampered";const raw=JSON.stringify(value);localStorage.setItem(key,raw);await act(async()=>root.unmount());root=createRoot(container);const fetch=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetch);await mount();expect(container.textContent).toContain("Places couldn’t load");expect(localStorage.getItem(key)).toBe(raw);expect(fetch).toHaveBeenCalledTimes(1);});
});

it("locks editing during hierarchy refresh and retains uncertainty after a lost-ack403",async()=>{let finish:((value:Response)=>void)|undefined,refreshing=false,posts=0;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST"){posts++;if(posts===1)throw new Error("lost acknowledgement");return Response.json({code:"venue_places_denied"},{status:403});}if(refreshing)return new Promise<Response>(resolve=>{finish=resolve;});return Response.json(workspace);}));await mount();await fill("Place name","A");refreshing=true;await click("Refresh places");expect(field("Place name").disabled).toBe(true);await until(()=>!!finish);await act(async()=>finish!(Response.json(workspace)));await until(()=>!field("Place name").disabled);expect(field("Place name").value).toBe("A");await create();await click("Add place");await until(()=>container.textContent?.includes("Place change not confirmed yet")===true);const original=readVenuePlaceRecovery(user,scope).journal!.request;await resend();await until(()=>posts===2);expect(readVenuePlaceRecovery(user,scope).journal?.status).toBe("uncertain");expect(readVenuePlaceRecovery(user,scope).journal?.request).toEqual(original);expect(container.textContent).not.toContain("Clear this place change");});


it("blocks the final placement POST when service becomes locked during transport digest validation",async()=>{const fetch=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetch);await mount();await create();const original=crypto.subtle.digest.bind(crypto.subtle);let calls=0,release!:()=>void,entered!:()=>void;const held=new Promise<void>(resolve=>{entered=resolve;});vi.spyOn(crypto.subtle,"digest").mockImplementation((algorithm,data)=>{if(++calls!==2)return original(algorithm,data);entered();return new Promise<ArrayBuffer>((resolve,reject)=>{release=()=>{void original(algorithm,data).then(resolve,reject);};});});await click("Add place");await held;const raw=localStorage.getItem(venuePlaceRecoveryKey(user,scope));expect(readVenuePlaceRecovery(user,scope).journal?.status).toBe("uncertain");await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={true} onCommitted={committed}/>));await act(async()=>{release();await new Promise(resolve=>setTimeout(resolve,10));});expect(fetch).toHaveBeenCalledTimes(1);expect(localStorage.getItem(venuePlaceRecoveryKey(user,scope))).toBe(raw);expect(committed).not.toHaveBeenCalled();});


it("makes no place read while collapsed, even across a visibility recheck",async()=>{
 const fetch=vi.fn(async()=>Response.json(workspace));vi.stubGlobal("fetch",fetch);
 await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>));
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(fetch).not.toHaveBeenCalled();
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));expect(fetch).toHaveBeenCalled();
 await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());fetch.mockClear();
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(fetch).not.toHaveBeenCalled();
});
it("releases the parent dirty lock when a recheck denies place access",async()=>{
 let denied=false;const dirty=vi.fn();vi.stubGlobal("fetch",vi.fn(async()=>Response.json(denied?{...workspace,permissions:{managePlaces:false,placeSealed:false}}:workspace)));
 await act(async()=>root.render(<VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed} onDirty={dirty}/>));
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));await fill("Place name","draft");expect(dirty).toHaveBeenLastCalledWith(true);
 denied=true;await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 await until(()=>container.textContent?.includes("You no longer have access")===true);
 // A kept draft still holds Service, because Service refuses to send while one is kept; setting it aside lets go.
 expect(dirty).toHaveBeenLastCalledWith(true);await click("Set this place change aside");expect(dirty).toHaveBeenLastCalledWith(false);
});
it("preserves a quota-failed placement name and exact input across visibility revalidation without hidden writes",async()=>{
 let resolve!:(response:Response)=>void,checking=false;
 const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[selected],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?(checking?new Promise<Response>(done=>{resolve=done;}):Response.json(stock)):Response.json(workspace)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>}</StockWorkspaceLoader>));
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));
 const node=field("Place name"),backing=window.localStorage,write=vi.fn(()=>{throw new Error("quota");});
 vi.spyOn(window,"localStorage","get").mockReturnValue({get length(){return backing.length;},clear:backing.clear.bind(backing),key:backing.key.bind(backing),getItem:backing.getItem.bind(backing),setItem:write,removeItem:backing.removeItem.bind(backing)});
 expect((node as HTMLInputElement).disabled).toBe(false);await fill("Place name","latest unsaved private bin");expect(write).toHaveBeenCalled();expect(node.value).toBe("latest unsaved private bin");expect(container.textContent).toContain("This device couldn’t save the edit");write.mockClear();checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(node.closest("[hidden][inert]")).not.toBeNull();await click("Add place");expect(write).not.toHaveBeenCalled();
 await act(async()=>resolve(Response.json(stock)));
 expect(field("Place name")).toBe(node);expect(node.closest("[hidden]")).toBeNull();expect(node.value).toBe("latest unsaved private bin");expect(container.textContent).toContain("This device couldn’t save the edit");expect(write).not.toHaveBeenCalled();expect(committed).not.toHaveBeenCalled();
});


it("uses fresh per-action placement permissions after stock-authorized visibility without replacing entered drafts",async()=>{
 let checking=false;
 const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[selected],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>url.startsWith("/api/pilot/stock")?Response.json(stock):Response.json(checking?{...workspace,permissions:{managePlaces:false,placeSealed:true}}:workspace)));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>}</StockWorkspaceLoader>));
 await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));await fill("Place name","Preserved private draft");const node=field("Place name");checking=true;
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 expect(field("Place name")).toBe(node);expect(node.value).toBe("Preserved private draft");expect(node.disabled).toBe(true);expect(field("Place action").disabled).toBe(false);expect(node.closest("[hidden]")).toBeNull();expect(committed).not.toHaveBeenCalled();
});


it("permits explicit place recovery retry after visibility cancels the first deferred place read",async()=>{
 let first=true,release!:(response:Response)=>void;
 const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[selected],lots:[]};
 vi.stubGlobal("fetch",vi.fn(async(url:string)=>{if(url.startsWith("/api/pilot/stock"))return Response.json(stock);if(first){first=false;return new Promise<Response>(done=>{release=done;});}return Response.json(workspace);}));
 await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{()=> <VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={committed}/>}</StockWorkspaceLoader>));
 await click("Places and moving bottles");await until(()=>typeof release==="function");expect(container.querySelector('[aria-label="Place name"]')).toBeNull();
 await act(async()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}})));
 await click("Load places again");await until(()=>!!container.querySelector('[aria-label="Place name"]'));await fill("Place name","Fresh recovered field");
 await act(async()=>release(Response.json({...workspace,places:[]})));
 expect(field("Place name").value).toBe("Fresh recovered field");expect(container.textContent).toContain("All places (4)");
});

describe("a move can’t be sent before it is complete",()=>{
 const button=(text:string)=>[...container.querySelectorAll<HTMLButtonElement>("button")].find(node=>node.textContent?.trim()===text);
 const answering=()=>vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return Response.json(workspace);const request=JSON.parse(String(init.body)) as VenuePlaceRequest;return Response.json({actorUserId:user,scope,canonicalRequest:String(init.body),requestSha256:await venuePlaceSha256(String(init.body)),receipt:receipt(request)});});
 it("names the next thing needed and keeps the tick and the button off until nothing is missing",async()=>{
  const fetch=answering();vi.stubGlobal("fetch",fetch);await mount();await fill("Place action","move");
  const waiting=(text:string)=>{expect(container.textContent).toContain(text);expect(checkbox("I checked this place change").disabled).toBe(true);expect(button("Move bottle")!.disabled).toBe(true);const described=button("Move bottle")!.getAttribute("aria-describedby");expect(document.getElementById(described!)?.textContent).toBe(text);};
  await fill("Destination place",id(13));await fill("Move reason","For service");waiting("Choose a sealed bottle, then press “Use this bottle”.");
  await click("Use this bottle");waiting("Choose the new place.");
  await fill("Destination place",id(13));await fill("Move reason","  ");waiting("Say why it’s moving.");
  await fill("Move reason","For service");expect(checkbox("I checked this place change").disabled).toBe(false);expect(container.textContent).toContain("Tick the box once you’ve checked it.");expect(button("Move bottle")!.disabled).toBe(true);
  await act(async()=>field("I checked this place change").click());expect(button("Move bottle")!.disabled).toBe(false);expect(button("Move bottle")!.hasAttribute("aria-describedby")).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
 });
 it("asks for a new place’s home and name",async()=>{
  vi.stubGlobal("fetch",answering());await mount();expect(container.textContent).toContain("Choose where the new place goes.");
  await fill("Parent place",id(11));expect(container.textContent).toContain("Give the new place a name.");expect(button("Add place")!.disabled).toBe(true);
  await fill("Place name","é".repeat(201));expect(container.textContent).toContain("Use a shorter name, up to 200 characters.");
 });
 it("drops a stray space from a phone keyboard, then swaps the form for the result and back with Done",async()=>{
  const fetch=answering();vi.stubGlobal("fetch",fetch);await mount();await fill("Place action","move");await click("Use this bottle");await fill("Destination place",id(13));await fill("Move reason","For service ");
  await act(async()=>field("I checked this place change").click());expect((field("Move reason")).value).toBe("For service");expect(checkbox("I checked this place change").checked).toBe(true);
  await click("Move bottle");await until(()=>container.textContent?.includes("Place change recorded")===true);
  const post=fetch.mock.calls.find(([,init])=>init?.method==="POST")!;expect(JSON.parse(String(post[1]!.body)).command.reason).toBe("For service");
  expect(container.querySelector('[aria-label="Place action"]')).toBeNull();expect(container.textContent).not.toContain("Moving bottle ");expect(document.activeElement?.getAttribute("aria-label")).toBe("Last place change");
  await click("Done");await until(()=>!!container.querySelector('[aria-label="Place action"]'));expect(container.textContent).not.toContain("Place change recorded");expect(document.activeElement?.contains(field("Place action"))).toBe(true);expect(document.activeElement).not.toBe(document.body);
 });
 it("frees the page again after a recorded move refreshes stock and renews access",async()=>{
  const stock={actorUserId:user,scope,context:{businessName:"Business",venueName:"Venue"},bottles:[selected],lots:[]},places=answering();
  const fetch=vi.fn(async(url:string,init?:RequestInit)=>url.startsWith("/api/pilot/stock")?(await gate(),Response.json(stock)):places(url,init));vi.stubGlobal("fetch",fetch);
  let gate=()=>Promise.resolve();
  const stockReads=()=>fetch.mock.calls.filter(([url])=>url.startsWith("/api/pilot/stock")).length,dirty=vi.fn();
  await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{(_data,refresh)=><VenuePlacesPanel actorUserId={user} scope={scope} selected={selected} locked={false} onCommitted={refresh} onDirty={dirty}/>}</StockWorkspaceLoader>));
  await until(()=>!!button("Places and moving bottles"));await click("Places and moving bottles");await until(()=>!!container.querySelector('[aria-label="Place action"]'));
  await fill("Place action","move");await click("Use this bottle");await fill("Destination place",id(13));await fill("Move reason","For service");
  let refreshed!:()=>void;const held=new Promise<void>(done=>{refreshed=done;});gate=()=>held;
  await act(async()=>field("I checked this place change").click());const before=stockReads();await click("Move bottle");
  await until(()=>container.textContent?.includes("Place change recorded")===true&&stockReads()===before+1);
  expect(container.textContent).toContain("Refreshing stock");for(const waiting of ["Done","Refresh places"])expect(button(waiting)!.disabled).toBe(true);
  await act(async()=>refreshed());await until(()=>!container.textContent?.includes("Refreshing stock"));
  expect(button("Done")!.disabled).toBe(false);await click("Done");await until(()=>!!container.querySelector('[aria-label="Place action"]'));
  await until(()=>dirty.mock.lastCall?.[0]===false);
 });
 it("leaves the tick off when the tidied text can’t be kept on this device",async()=>{
  const fetch=answering();vi.stubGlobal("fetch",fetch);await mount();await fill("Parent place",id(11));await fill("Place name","New room ");
  const backing=window.localStorage;vi.spyOn(window,"localStorage","get").mockReturnValue({length:backing.length,clear:backing.clear.bind(backing),key:backing.key.bind(backing),getItem:backing.getItem.bind(backing),setItem:()=>{throw new Error("quota");},removeItem:backing.removeItem.bind(backing)});
  await act(async()=>field("I checked this place change").click());
  expect(container.textContent).toContain("This device couldn’t save the edit.");expect(checkbox("I checked this place change").checked).toBe(false);expect(button("Add place")!.disabled).toBe(true);
 });
 it("asks again for a place that stopped being used, without locking or sending",async()=>{
  let closed=false,arrive!:()=>void;const held=new Promise<void>(done=>{arrive=done;}),post=vi.fn();vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST")post();if(closed)await held;return Response.json(closed?{...workspace,places:workspace.places.map(place=>place.placeId===id(13)?{...place,active:false}:place)}:workspace);}));
  await mount();await fill("Place action","move");await click("Use this bottle");await fill("Destination place",id(13));await fill("Move reason","For service");expect(checkbox("I checked this place change").disabled).toBe(false);
  closed=true;await click("Refresh places");expect(button("Clear this change")!.disabled).toBe(true);await act(async()=>arrive());await until(()=>container.textContent?.includes("Choose the new place.")===true&&!button("Refresh places")!.disabled);
  expect(checkbox("I checked this place change").disabled).toBe(true);expect(field("Destination place").value).toBe("");expect((field("Move reason")).value).toBe("For service");expect(button("Clear this change")!.disabled).toBe(false);expect(post).not.toHaveBeenCalled();
 });
});
