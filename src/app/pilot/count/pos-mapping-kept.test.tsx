import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {PosMappingPanel} from "./pos-mapping-panel";
import {PosMappingImportPanel} from "./pos-mapping-import-panel";
import {mappingCatalog,mappingReceipt,actorUserId,scope,v2Csv,v2Receipt,id} from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import {catalog} from "@/domains/pilot/pos/import.fixtures.test-helper";
import {readV2Recovery,v2RecoveryKey} from "@/domains/pilot/pos/import-v2-recovery";
import {mappingRecoveryKey,readMappingRecovery} from "@/domains/pilot/pos/mapping-recovery";
vi.mock("motion/react",()=>{const element=(tag:string)=>function MockMotion(props:Record<string,unknown>){const{children,initial:_i,layout:_l,layoutId:_id,layoutDependency:_d,animate:_a,transition:_t,whileTap:_w,...dom}=props;return createElement(tag,dom,children as ReactNode);};return{motion:{button:element("button"),section:element("section"),span:element("span")}};});
let root:Root,container:HTMLDivElement;const confirmed=vi.fn();
beforeEach(()=>{localStorage.clear();confirmed.mockReset();(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;vi.spyOn(window,"matchMedia").mockReturnValue({matches:true,media:"",onchange:null,addEventListener:vi.fn(),removeEventListener:vi.fn(),addListener:vi.fn(),removeListener:vi.fn(),dispatchEvent:()=>true});container=document.createElement("div");document.body.append(container);root=createRoot(container);});
afterEach(async()=>{await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();});
async function until(condition:()=>boolean){for(let n=0;n<100;n++){if(condition())return;await act(async()=>{await new Promise(resolve=>setTimeout(resolve,5));});}throw new Error("C5 UI did not settle");}
async function click(text:string){const button=[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text);if(!button)throw new Error(`Missing ${text}`);await act(async()=>button.click());}
function field(label:string){const node=container.querySelector<HTMLInputElement|HTMLSelectElement|HTMLTextAreaElement>(`[aria-label="${label}"]`);if(!node)throw new Error(`Missing ${label}`);return node;}
async function fill(label:string,value:string){const node=field(label),prototype=node instanceof HTMLSelectElement?HTMLSelectElement.prototype:node instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;await act(async()=>{Object.getOwnPropertyDescriptor(prototype,"value")!.set!.call(node,value);node.dispatchEvent(new Event(node instanceof HTMLSelectElement?"change":"input",{bubbles:true}));});}
async function mountV2(){await act(async()=>root.render(<PosMappingImportPanel actorUserId={actorUserId} scope={scope} priorRevisions={[]} onConfirmed={confirmed}/>));await click("Opt in to synthetic CSV v2 item mapping");await until(()=>!!container.querySelector('[aria-label="Synthetic CSV v2 source"]')||!!container.textContent?.includes("recovery is unavailable or corrupt"));}
async function parse(){await fill("Synthetic CSV v2 source",v2Csv);await click("Parse and retain CSV v2");}
async function reviewMapped(){await click("Review and pin row 1 mapping");await fill("V2 row 1 reason","Explicit reviewed source interpretation");await act(async()=>field("I reviewed every v2 row").click());await fill("Type IMPORT for v2","import");}

const reads=()=>Response.json({mappings:mappingCatalog,catalog});
const lost=async(_url:string,init?:RequestInit)=>{if(init?.method==="POST")throw new Error("lost");return reads();};
const enabled=(text:string)=>{const b=[...container.querySelectorAll<HTMLButtonElement>("button")].find(x=>x.textContent?.trim()===text);return !!b&&!b.disabled;};
async function mountMapping(){await act(async()=>root.render(<PosMappingPanel actorUserId={actorUserId} scope={scope}/>));await click("Review effective source mappings");await until(()=>!!container.querySelector('[aria-label="Exact source item key"]'));}
async function fillMapping(denominator:string){for(const[label,value]of[["Exact source item key","new-item"],["Exact source unit","glass"],["New effective start (YYYY-MM-DDTHH:mm:ssZ)","2026-10-12T00:00:00Z"],["Recipe numerator ml","150"],["Recipe denominator source units",denominator],["Review evidence","Reviewed independent stable key"],["Exact approved target package",id(16)]])await fill(label,value);await act(async()=>field("I reviewed this mapping version").click());await fill("Type MAP to confirm","MAP");}

it("never says a v2 source was kept when this device refused it, and keeps the text to try again",async()=>{
 vi.stubGlobal("fetch",vi.fn(async()=>reads()));await mountV2();await parse();const kept=localStorage.getItem(v2RecoveryKey(actorUserId,scope)),longer=v2Csv+"Sale-2,1,Another wine,1,glass,sale,2026-10-10T13:00:00Z,item-A,catalog_item\n";
 await fill("Synthetic CSV v2 source",longer);const full=vi.spyOn(localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});
 await click("Parse and retain CSV v2");
 expect(container.textContent).not.toContain("Every source row remains visible");expect(container.textContent).toContain("couldn’t keep the new source");
 expect(field("Synthetic CSV v2 source").value).toBe(longer);expect(localStorage.getItem(v2RecoveryKey(actorUserId,scope))).toBe(kept);
 full.mockRestore();await click("Parse and retain CSV v2");
 expect(container.textContent).toContain("Every source row remains visible");expect(readV2Recovery(actorUserId,scope).draft).toMatchObject({content:longer,reviews:[{ordinal:1},{ordinal:2}]});
});

it("keeps unparsed v2 text through a refresh that works and one that fails",async()=>{
 let fail=false;vi.stubGlobal("fetch",vi.fn(async()=>fail?Response.json({},{status:503}):reads()));await mountV2();await fill("Synthetic CSV v2 source","twenty rows, not parsed");
 await click("Refresh mapping heads and v2 recovery");await until(()=>enabled("Refresh mapping heads and v2 recovery"));expect(field("Synthetic CSV v2 source").value).toBe("twenty rows, not parsed");
 fail=true;await click("Refresh mapping heads and v2 recovery");await until(()=>container.textContent!.includes("unavailable"));
 fail=false;await click("Reload v2 access and recovery");await until(()=>!!container.querySelector('[aria-label="Synthetic CSV v2 source"]'));expect(field("Synthetic CSV v2 source").value).toBe("twenty rows, not parsed");
});

it.each([false,true])("takes another tab's settled v2 result by refreshing, blocked first: %s",async blocked=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountV2();await parse();await reviewMapped();await click("Retain and commit reviewed v2 batch");await until(()=>enabled("Retry exact saved v2 batch"));
 const kept=readV2Recovery(actorUserId,scope),request=kept.journal!.request;localStorage.setItem(v2RecoveryKey(actorUserId,scope),JSON.stringify({...kept,journal:{...kept.journal,status:"confirmed",acknowledgementSha256:kept.journal!.requestSha256,receipt:v2Receipt(request)}}));
 if(blocked){await click("Retry exact saved v2 batch");await until(()=>container.textContent!.includes("retained v2 review changed"));}
 await click("Refresh mapping heads and v2 recovery");await until(()=>container.textContent!.includes("CSV v2 batch confirmed"));
 expect(enabled("Clear final v2 attempt")).toBe(true);expect(readV2Recovery(actorUserId,scope).journal?.request).toEqual(request);
});

it("takes another tab's settled mapping by refreshing after its own retry was stopped",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountMapping();await fillMapping("1");await click("Retain and append mapping version");await until(()=>enabled("Retry exact saved mapping"));
 const kept=readMappingRecovery(actorUserId,scope);localStorage.setItem(mappingRecoveryKey(actorUserId,scope),JSON.stringify({...kept,journal:{...kept.journal,status:"confirmed",receipt:mappingReceipt(kept.journal!.request)}}));
 await click("Retry exact saved mapping");await until(()=>container.textContent!.includes("exact retained mapping changed"));
 await click("Refresh versions and recovery");await until(()=>container.textContent!.includes("Mapping confirmed"));expect(enabled("Clear final mapping attempt")).toBe(true);
});

it("marks a zero recipe term, keeps nothing as a send, and sends once it is corrected",async()=>{
 let posts=0;vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method==="POST")posts++;return lost(_url,init);}));
 await mountMapping();await fillMapping("0");await click("Retain and append mapping version");
 const input=field("Recipe denominator source units");await until(()=>input.getAttribute("aria-invalid")==="true");
 expect(document.getElementById(input.getAttribute("aria-describedby")!)?.textContent).toContain("whole number from 1");expect(container.textContent).not.toContain("retained mapping changed");
 expect(input.disabled).toBe(false);expect(posts).toBe(0);expect(readMappingRecovery(actorUserId,scope).journal).toBeNull();
 await fill("Recipe denominator source units","1");expect(input.getAttribute("aria-invalid")).toBeNull();await act(async()=>field("I reviewed this mapping version").click());await fill("Type MAP to confirm","MAP");
 await click("Retain and append mapping version");await until(()=>posts===1);
});
