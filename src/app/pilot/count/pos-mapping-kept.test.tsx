import {act,createElement,type ReactNode} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {PosMappingPanel} from "./pos-mapping-panel";
import {PosMappingImportPanel} from "./pos-mapping-import-panel";
import {mappingCatalog,mappingReceipt,actorUserId,scope,v2Csv,v2Receipt,id} from "@/domains/pilot/pos/mapping.fixtures.test-helper";
import {posImportSha256} from "@/domains/pilot/pos/import-csv";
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

const leaves=()=>{const e=new Event("beforeunload",{cancelable:true});window.dispatchEvent(e);return !e.defaultPrevented;};
async function close(){await act(async()=>container.querySelector<HTMLButtonElement>('[aria-label="Close action panel"]')!.click());}
const refuseWrites=()=>vi.spyOn(localStorage,"setItem").mockImplementation(()=>{throw new Error("full");});

it("shows and guards unparsed v2 text while a refresh has failed",async()=>{
 let fail=false;vi.stubGlobal("fetch",vi.fn(async()=>fail?Response.json({},{status:503}):reads()));await mountV2();await fill("Synthetic CSV v2 source","twenty rows, not parsed");
 fail=true;await click("Refresh mapping heads and v2 recovery");await until(()=>container.textContent!.includes("unavailable"));
 expect(field("Unsaved v2 source").value).toBe("twenty rows, not parsed");expect(leaves()).toBe(false);
 await close();expect(field("Unsaved v2 source").value).toBe("twenty rows, not parsed");
 fail=false;await click("Reload v2 access and recovery");await until(()=>enabled("Refresh mapping heads and v2 recovery"));expect(field("Synthetic CSV v2 source").value).toBe("twenty rows, not parsed");
 await fill("Synthetic CSV v2 source","");expect(leaves()).toBe(true);
});

it("empties the sent v2 rows after a character was typed and undone",async()=>{
 vi.stubGlobal("fetch",vi.fn(async(_url:string,init?:RequestInit)=>{if(init?.method!=="POST")return reads();const body=String(init.body),request=JSON.parse(body);return Response.json({actorUserId,scope,canonicalRequest:body,requestSha256:await posImportSha256(body),receipt:v2Receipt(request)});}));
 await mountV2();await parse();await fill("Synthetic CSV v2 source",v2Csv+"x");await fill("Synthetic CSV v2 source",v2Csv);await reviewMapped();
 await click("Retain and commit reviewed v2 batch");await until(()=>enabled("Clear final v2 attempt"));await click("Clear final v2 attempt");
 expect(field("Synthetic CSV v2 source").value).toBe("");expect(leaves()).toBe(true);
});

it("holds a mapping edit this device refused through a refresh, then keeps or drops it as chosen",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountMapping();await fill("Recipe numerator ml","150");
 for(const choice of ["Keep my change","Use what is saved"]){
  const full=refuseWrites();await fill("Recipe numerator ml","250");expect(field("Recipe numerator ml").value).toBe("250");expect(leaves()).toBe(false);
  await click("Refresh versions and recovery");await until(()=>enabled("Refresh versions and recovery"));
  expect(field("Recipe numerator ml").value).toBe("250");expect(container.textContent).toContain("Recipe numerator ml: 250 here, 150 saved");expect(field("I reviewed this mapping version").disabled).toBe(true);
  await click("Keep my change");expect(field("Recipe numerator ml").value).toBe("250");expect(readMappingRecovery(actorUserId,scope).draft.recipeNumeratorMl).toBe("150");
  full.mockRestore();await click(choice);await until(()=>enabled("Refresh versions and recovery"));
  const kept=choice==="Keep my change"?"250":"150";expect(field("Recipe numerator ml").value).toBe(kept);expect(readMappingRecovery(actorUserId,scope).draft.recipeNumeratorMl).toBe(kept);expect(container.textContent).not.toContain("Your last change isn’t saved");
  await fill("Recipe numerator ml","150");
 }
});

it("holds a v2 row edit this device refused, and never adds it to a different source",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountV2();await parse();let full=refuseWrites();await fill("V2 row 1 reason","Checked");
 await click("Refresh mapping heads and v2 recovery");await until(()=>enabled("Refresh mapping heads and v2 recovery"));
 expect(field("V2 row 1 reason").value).toBe("Checked");expect(container.textContent).toContain("Row 1 reason: Checked here, empty saved");expect(leaves()).toBe(false);
 full.mockRestore();await click("Keep my change");expect(readV2Recovery(actorUserId,scope).draft.reviews[0].reason).toBe("Checked");expect(leaves()).toBe(true);
 full=refuseWrites();await fill("V2 row 1 reason","Checked twice");full.mockRestore();
 const kept=readV2Recovery(actorUserId,scope),other=v2Csv.replace("Sale-1","Sale-9");expect(other).not.toBe(v2Csv);localStorage.setItem(v2RecoveryKey(actorUserId,scope),JSON.stringify({...kept,draft:{...kept.draft,content:other}}));
 await click("Refresh mapping heads and v2 recovery");await until(()=>container.textContent!.includes("saved source is a different one"));expect(enabled("Keep my change")).toBe(false);
 await click("Use what is saved");await until(()=>enabled("Refresh mapping heads and v2 recovery"));expect(field("V2 row 1 reason").value).toBe("Checked");expect(leaves()).toBe(true);
});

it("drops mapping field errors once the saved values are read again",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountMapping();await fillMapping("0");await click("Retain and append mapping version");await until(()=>field("Recipe denominator source units").getAttribute("aria-invalid")==="true");
 const kept=readMappingRecovery(actorUserId,scope);localStorage.setItem(mappingRecoveryKey(actorUserId,scope),JSON.stringify({...kept,draft:{...kept.draft,recipeDenominatorUnits:"1"}}));
 await click("Refresh versions and recovery");await until(()=>field("Recipe denominator source units").value==="1");expect(field("Recipe denominator source units").getAttribute("aria-invalid")).toBeNull();
});

const navigates=()=>{const e=new Event("terroir:workspace-navigation",{cancelable:true});window.dispatchEvent(e);return !e.defaultPrevented;};
it.each(["mapping","v2"] as const)("keeps guarding an unconfirmed %s send while a refresh has failed, and lets go once it is settled",async panel=>{
 const v2=panel==="v2",refresh=v2?"Refresh mapping heads and v2 recovery":"Refresh versions and recovery",reload=v2?"Reload v2 access and recovery":"Reload mapping access and recovery",retry=v2?"Retry exact saved v2 batch":"Retry exact saved mapping";
 let fail=false;vi.stubGlobal("fetch",vi.fn(async(url:string,init?:RequestInit)=>fail?Response.json({},{status:503}):lost(url,init)));
 if(v2){await mountV2();await parse();await reviewMapped();await click("Retain and commit reviewed v2 batch");}else{await mountMapping();await fillMapping("1");await click("Retain and append mapping version");}
 await until(()=>enabled(retry));fail=true;await click(refresh);await until(()=>container.textContent!.includes("unavailable"));
 expect(container.textContent).toContain("A send that isn’t confirmed yet is still kept on this device");expect(leaves()).toBe(false);expect(navigates()).toBe(false);
 await close();expect(enabled(reload)).toBe(true);
 fail=false;await click(reload);await until(()=>enabled(retry));expect(leaves()).toBe(false);
 fail=true;await click(refresh);await until(()=>container.textContent!.includes("unavailable"));
 if(v2){const kept=readV2Recovery(actorUserId,scope);localStorage.setItem(v2RecoveryKey(actorUserId,scope),JSON.stringify({...kept,journal:{...kept.journal,status:"rejected"}}));}
 else{const kept=readMappingRecovery(actorUserId,scope);localStorage.setItem(mappingRecoveryKey(actorUserId,scope),JSON.stringify({...kept,journal:{...kept.journal,status:"rejected"}}));}
 fail=false;await click(reload);await until(()=>enabled(refresh));expect(leaves()).toBe(true);expect(navigates()).toBe(true);
});

it("never adds a v2 row edit to a row another tab has since interpreted differently",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await mountV2();await parse();await fill("V2 row 1 disposition","accepted");await fill("V2 row 1 ml","150");
 const full=refuseWrites();await fill("V2 row 1 ml","250");full.mockRestore();expect(field("V2 row 1 ml").value).toBe("250");
 const kept=readV2Recovery(actorUserId,scope),version=mappingCatalog.versions[0];
 localStorage.setItem(v2RecoveryKey(actorUserId,scope),JSON.stringify({...kept,draft:{...kept.draft,reviews:[{...kept.draft.reviews[0],interpretation:"mapped",mapping:version,packageId:version.packageId,quantityMl:"300"}]}}));
 const theirs=readV2Recovery(actorUserId,scope).draft;
 await click("Refresh mapping heads and v2 recovery");await until(()=>container.textContent!.includes("This row was changed since"));
 expect(container.textContent).toContain("Row 1 whole ml: 250 here, 300 saved");expect(enabled("Keep my change")).toBe(false);expect(leaves()).toBe(false);
 await click("Use what is saved");await until(()=>enabled("Refresh mapping heads and v2 recovery"));expect(readV2Recovery(actorUserId,scope).draft).toEqual(theirs);expect(leaves()).toBe(true);
});

async function heldNumerator(){await mountMapping();await fill("Exact source item key","item-A");await fill("Recipe numerator ml","150");await fill("Review evidence","Old notes");const full=refuseWrites();await fill("Recipe numerator ml","250");full.mockRestore();}
function otherMappingTab(patch:Record<string,unknown>){const kept=readMappingRecovery(actorUserId,scope);localStorage.setItem(mappingRecoveryKey(actorUserId,scope),JSON.stringify({...kept,draft:{...kept.draft,...patch}}));}
it("keeps only the mapping field that was edited, and leaves another tab's newer fields alone",async()=>{
 vi.stubGlobal("fetch",vi.fn(lost));await heldNumerator();otherMappingTab({evidence:"New notes"});
 await click("Refresh versions and recovery");await until(()=>enabled("Refresh versions and recovery"));
 expect(field("Recipe numerator ml").value).toBe("250");expect(field("Review evidence").value).toBe("New notes");expect(container.textContent).not.toContain("Review evidence: ");
 await click("Keep my change");expect(readMappingRecovery(actorUserId,scope).draft).toMatchObject({recipeNumeratorMl:"250",evidence:"New notes"});expect(leaves()).toBe(true);
});
it.each([{sourceItemId:"item-B"},{seriesId:id(90),expectedHeadVersionId:id(91)}])("never adds a mapping edit to another item or version: %o",async patch=>{
 vi.stubGlobal("fetch",vi.fn(lost));await heldNumerator();otherMappingTab(patch);
 await click("Refresh versions and recovery");await until(()=>container.textContent!.includes("another item or version now"));
 expect(container.textContent).toContain("Recipe numerator ml: 250 here, 150 saved");expect(field("Recipe numerator ml").value).toBe("150");expect(enabled("Keep my change")).toBe(false);expect(leaves()).toBe(false);
 await click("Use what is saved");await until(()=>enabled("Refresh versions and recovery"));expect(readMappingRecovery(actorUserId,scope).draft).toMatchObject({...patch,recipeNumeratorMl:"150"});expect(leaves()).toBe(true);
});
