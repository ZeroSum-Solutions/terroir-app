import {act,useEffect,useLayoutEffect} from "react";
import {createRoot,type Root} from "react-dom/client";
import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {StockWorkspaceLoader} from "./stock-workspace";
import type {StockLoad} from "./physical-client-api";
import {usePhysicalOperation} from "./use-physical-operation";
import {bottle,id,scope} from "@/domains/custody/fixtures.test-helper";
import {createServiceCommand,canonicalServicePayload,previewServiceCommand} from "@/domains/custody/physical-command";
import {createDisposalCommand} from "@/domains/custody/write-off";
import {assertPhysicalSnapshot,readPhysicalJournal} from "@/domains/custody/physical-recovery";
import type {StockWorkspace} from "@/domains/custody/stock-read";
import type {PhysicalRequest} from "@/domains/custody/physical-request";
import type {TransportOutcome} from "./physical-client-api";
const {send,load}=vi.hoisted(()=>({send:vi.fn(),load:vi.fn()}));
vi.mock("./physical-client-api",()=>({sendPhysicalRequest:send,loadStock:load}));
const first:PhysicalRequest={version:1,actorUserId:id(90),scope,operationKey:id(20),action:"service",command:createServiceCommand(bottle,scope,{kind:"pour",operationKey:id(20),amountMl:125})};
if(first.action!=="service")throw new Error("fixture");
const after=previewServiceCommand(first.command,bottle,scope);
const next:PhysicalRequest={...first,operationKey:id(23),command:createServiceCommand(after,scope,{kind:"pour",operationKey:id(23),amountMl:50})};
const workspace:StockWorkspace={actorUserId:id(90),scope,context:{businessName:"Business",venueName:"Venue"},bottles:[],lots:[]};
function receipt(r:PhysicalRequest){if(r.action!=="service")throw new Error("fixture");return{version:1,kind:"physical_service",...scope,operationKey:r.operationKey,canonicalPayload:canonicalServicePayload(r.command),eventId:id(r.operationKey===first.operationKey?21:24),replayed:false,postState:previewServiceCommand(r.command,r.operationKey===first.operationKey?bottle:after,scope)};}
function Harness({data=workspace,request=first,onConfirmed=()=>{}}:{data?:StockWorkspace;request?:PhysicalRequest;onConfirmed?:(request?:PhysicalRequest)=>void}){const op=usePhysicalOperation(data,"service",onConfirmed);return<><button onClick={()=>void op.submit(request)}>First</button><button onClick={()=>void op.submit(next)}>Next</button><button onClick={()=>op.journal&&void op.submit(op.journal.request)}>Retry</button><button onClick={op.abandonRejected}>Clear</button><p>{op.journal?.status} {op.notice}</p><output>busy:{String(op.busy)}</output></>;}
const roots:Root[]=[];
beforeEach(()=>{(globalThis as typeof globalThis&{IS_REACT_ACT_ENVIRONMENT:boolean}).IS_REACT_ACT_ENVIRONMENT=true;localStorage.clear();send.mockReset();load.mockReset();});
afterEach(async()=>{for(const root of roots.splice(0))await act(async()=>root.unmount());document.body.innerHTML="";vi.restoreAllMocks();vi.unstubAllGlobals();localStorage.clear();});
async function mount(){const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<Harness/>));return{root,container};}
async function click(container:HTMLElement,label:string){await act(async()=>[...container.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent===label)!.click());}
describe("physical journal cross-instance lifecycle",()=>{
 it("allows the next reviewed command after a confirmed command without replacing an unseen basis",async()=>{send.mockImplementation(async(r:PhysicalRequest)=>({kind:"confirmed",receipt:receipt(r)}));const view=await mount();await click(view.container,"First");expect(view.container.textContent).toContain("confirmed");await click(view.container,"Next");expect(send).toHaveBeenCalledTimes(2);expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"service")).toMatchObject({ok:true,journal:{status:"confirmed",request:{operationKey:next.operationKey}}});});
 it("preserves uncertainty after an obsolete receipt, then recovers through an active identical retry",async()=>{
  const settles:Array<(v:TransportOutcome)=>void>=[];send.mockImplementation(()=>new Promise<TransportOutcome>(resolve=>settles.push(resolve)));const a=await mount();await click(a.container,"First");await act(async()=>a.root.unmount());roots.splice(roots.indexOf(a.root),1);
  const b=await mount();await click(b.container,"Retry");await act(async()=>settles[0]({kind:"confirmed",receipt:receipt(first)}));await act(async()=>settles[1]({kind:"uncertain"}));
  expect(b.container.textContent).toContain("couldn’t confirm this was recorded");expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"service")).toMatchObject({ok:true,journal:{status:"uncertain"}});
  await click(b.container,"Retry");expect(send.mock.calls.map(call=>JSON.stringify(call[0]))).toEqual(Array(3).fill(JSON.stringify(first)));await act(async()=>settles[2]({kind:"confirmed",receipt:receipt(first)}));
  expect(b.container.textContent).toContain("Recorded.");expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"service")).toMatchObject({ok:true,journal:{status:"confirmed",receipt:receipt(first)}});
 });
});


describe("identity-bound operation lifecycle across stock refresh", () => {
  it("settles an in-flight acknowledgement after an equal-identity new scope object refresh", async () => {
    let settle!: (value: TransportOutcome) => void;
    send.mockImplementation(() => new Promise<TransportOutcome>(resolve => { settle = resolve; }));
    const confirmed = vi.fn(); const view = await mount();
    await act(async () => view.root.render(<Harness onConfirmed={confirmed} />));
    await click(view.container, "First"); expect(view.container.textContent).toContain("busy:true");
    await act(async () => view.root.render(<Harness data={{ ...workspace, scope: { ...scope } }} onConfirmed={confirmed} />));
    expect(view.container.textContent).toContain("busy:true");
    await act(async () => settle({ kind: "confirmed", receipt: receipt(first) }));
    expect(view.container.textContent).toContain("busy:false"); expect(view.container.textContent).toContain("Recorded.");
    expect(confirmed).toHaveBeenCalledExactlyOnceWith(first);
  });
  const stock = (status: "open" | "sealed" | "closed"): StockWorkspace => ({ ...workspace, bottles: [{ bottle: { ...bottle, status }, custodyLocationId: id(15), locationLabel: "Bin A5",
    identity: { wineId: bottle.wineId, packageId: id(16), producerName: "Producer", wineName: "Wine", vintageKind: "year", vintageYear: 2021, volumeMl: 750 } }] });
  const undo: PhysicalRequest = { ...first, operationKey: id(26), command: createServiceCommand(after, scope, { kind: "undo", operationKey: id(26),
    reversalOfOperationKey: first.operationKey, restoreMl: 125, confirmsSameBottlePresent: true }) };
  const undoWriteOff: PhysicalRequest = { version: 1, actorUserId: id(90), scope, operationKey: id(27), action: "write_off", command: createDisposalCommand({ ...bottle, status: "closed", remainingMl: 0 }, scope,
    { kind: "undo", operationKey: id(27), reversalOfOperationKey: id(81), restoreMl: 750, restoreStatus: "sealed", confirmsSameBottlePresent: true }) };
  const NEEDS_COUNT = "If the amount left is wrong, the bottle needs a new count.";
  it.each([["open", `Discarded. ${NEEDS_COUNT}`], ["closed", "Discarded."]] as const)("says an %s bottle needs a new count only once the stock on screen is current, after a refused undo", async (status, settled) => {
    send.mockResolvedValue({ kind: "stale" }); let resolve!: (result: StockLoad) => void;
    load.mockResolvedValueOnce({ kind: "loaded", data: stock("open") }).mockImplementationOnce(() => new Promise<StockLoad>(done => { resolve = done; }));
    const container = document.createElement("div"); document.body.append(container); const root = createRoot(container); roots.push(root);
    await act(async () => root.render(<StockWorkspaceLoader preserveOnRefresh>{(data, refresh) => <Harness data={data} request={undo} onConfirmed={() => refresh()} />}</StockWorkspaceLoader>));
    const said = () => container.querySelector("p:not([role])")!.textContent!.trim();
    // The refusal says this stock is out of date, so it can't tell whether the bottle is still open.
    await click(container, "First"); expect(said()).toBe("stale Not recorded: this bottle was counted or changed after that entry. Discard it and reload.");
    await click(container, "Clear"); expect(said()).toBe("Discarded. Stock is reloading.");
    await act(async () => resolve({ kind: "loaded", data: stock(status) })); expect(said()).toBe(settled);
  });
  it("keeps the words for a refused undo after a reload", async () => {
    send.mockResolvedValue({ kind: "stale" });
    const view = await mount(); await act(async () => view.root.render(<Harness data={stock("open")} request={undo} />)); await click(view.container, "First");
    await act(async () => view.root.unmount()); roots.splice(roots.indexOf(view.root), 1);
    const again = await mount(); await act(async () => again.root.render(<Harness data={stock("open")} />));
    expect(again.container.textContent).toContain("Not recorded: this bottle was counted or changed after that entry. Discard it and reload."); expect(again.container.textContent).not.toContain("new count");
  });
  it.each([["a pour", undo], ["a write-off", undoWriteOff]])("never sends anyone to count a bottle that is not open after a refused undo of %s", async (_name, request) => {
    for (const kind of ["stale", "conflict"] as const) {
      send.mockResolvedValue({ kind });
      const view = await mount(); await act(async () => view.root.render(<Harness data={stock("closed")} request={request} />));
      await click(view.container, "First"); expect(view.container.textContent).toContain("Not recorded: "); expect(view.container.textContent).toContain("Discard it and reload.");
      expect(view.container.textContent).not.toMatch(/new count|try again/);
      await click(view.container, "Clear"); expect(view.container.textContent).toContain("Discarded.");
      expect(view.container.textContent).not.toMatch(/enter it again|new count/);
    }
  });
  const opened: PhysicalRequest = { ...first, operationKey: id(28), command: createServiceCommand({ ...bottle, status: "sealed", remainingMl: 750 }, scope, { kind: "open", operationKey: id(28), preservationMethod: "none" }) };
  const wasted: PhysicalRequest = { ...first, operationKey: id(29), command: createServiceCommand(bottle, scope, { kind: "waste", operationKey: id(29), amountMl: 125, reason: "Spill" }) };
  it("keeps the words for any other refused entry, also after a reload", async () => {
    send.mockResolvedValue({ kind: "stale" });
    const view = await mount(); await act(async () => view.root.render(<Harness request={opened} />)); await click(view.container, "First"); expect(view.container.textContent).toContain("Not recorded: stock changed since you started. Discard it and reload to try again.");
    await act(async () => view.root.unmount()); roots.splice(roots.indexOf(view.root), 1);
    const again = await mount(); expect(again.container.textContent).toContain("Not recorded: stock changed since you started. Discard it and reload to try again.");
    await click(again.container, "Clear"); expect(again.container.textContent).toContain("Discarded. Stock is reloading; enter it again once it shows.");
  });
  it.each([["pour", first, "stale", "stock changed since you started"], ["pour", first, "conflict", "this entry doesn’t match what is stored"], ["waste", wasted, "stale", "stock changed since you started"]] as const)("asks to check for a later count before a refused %s is entered again (%#)", async (_kind, request, kind, why) => {
    send.mockResolvedValue({ kind }); const CHECK = "Before you enter it again, check this bottle’s history: a later count may already include it.";
    const view = await mount(); await act(async () => view.root.render(<Harness request={request} />)); await click(view.container, "First");
    expect(view.container.textContent).toContain(`Not recorded: ${why}. Discard it and reload. ${CHECK}`); expect(view.container.textContent).not.toContain("try again");
    await click(view.container, "Clear"); expect(view.container.textContent).toContain(`Discarded. ${CHECK}`); expect(view.container.textContent).not.toContain("enter it again once");
  });
  it("keeps a late old-identity acknowledgement out of the new UI and its busy state", async () => {
    const settles: Array<(value: TransportOutcome) => void> = [];
    send.mockImplementation(() => new Promise<TransportOutcome>(resolve => settles.push(resolve)));
    const view = await mount(); await click(view.container, "First");
    const foreignScope = { actorId: id(91), tenantId: id(92), venueId: id(93) };
    const foreign: PhysicalRequest = { ...first, actorUserId: id(94), scope: foreignScope, operationKey: id(95),
      command: createServiceCommand({ ...bottle, tenantId: foreignScope.tenantId, venueId: foreignScope.venueId }, foreignScope,
        { kind: "pour", operationKey: id(95), amountMl: 50 }) };
    const confirmed = vi.fn();
    await act(async () => view.root.render(<Harness data={{ ...workspace, actorUserId: foreign.actorUserId, scope: foreignScope }} request={foreign} onConfirmed={confirmed} />));
    expect(view.container.textContent).toContain("busy:false"); await click(view.container, "First");
    expect(send).toHaveBeenCalledTimes(2); expect(view.container.textContent).toContain("busy:true");
    await act(async () => settles[0]({ kind: "confirmed", receipt: receipt(first) }));
    expect(confirmed).not.toHaveBeenCalled(); expect(view.container.textContent).toContain("busy:true");
    expect(view.container.textContent).not.toContain("Recorded.");
    expect(readPhysicalJournal(localStorage, first.actorUserId, scope, "service")).toMatchObject({ ok: true, journal: { status: "uncertain" } });
    await act(async () => settles[1]({ kind: "uncertain" }));
    expect(view.container.textContent).toContain("busy:false"); expect(view.container.textContent).toContain("couldn’t confirm this was recorded");
  });
});
function CountHarness({data=workspace,onConfirmed=()=>{}}:{data?:StockWorkspace;onConfirmed?:(request?:PhysicalRequest)=>void}){
 const op=usePhysicalOperation(data,"count",onConfirmed),request:PhysicalRequest={version:1,actorUserId:data.actorUserId,scope:data.scope,operationKey:id(91),action:"begin_count",command:{version:1,bottleIds:[bottle.bottleId],lotIds:[]}};
 return <><button onClick={()=>void op.submit(request)}>Count</button><p>{op.notice}</p><output>{op.journal?.status} busy:{String(op.busy)}</output></>;
}
it("shows a refusal's own words, and the general ones when it has none",async()=>{
 const mounted=async()=>{const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<CountHarness/>));await click(container,"Count");for(let n=0;n<100&&!container.textContent!.includes("stale busy:false");n++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,2));});return container.textContent;};
 send.mockResolvedValueOnce({kind:"stale",refusalCode:"PHYSICAL_COUNT_DELIVERY_REVERSED"});expect(await mounted()).toContain("was taken back out of stock");
 expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"count")).toMatchObject({ok:true,journal:{status:"stale",refusalCode:"PHYSICAL_COUNT_DELIVERY_REVERSED"}});
 localStorage.clear();send.mockResolvedValueOnce({kind:"stale"});expect(await mounted()).toContain("this count didn’t start");
});
it("checks count generation before any old journal read or settlement after ACK",async()=>{
 let settle!:(value:TransportOutcome)=>void;send.mockImplementation(()=>new Promise<TransportOutcome>(resolve=>{settle=resolve;}));
 const backing=window.localStorage,oldKey=`terroir:physical:v1:count:${workspace.actorUserId}:${scope.actorId}:${scope.tenantId}:${scope.venueId}`;let armed=false,oldReads=0,oldWrites=0;
 vi.spyOn(window,"localStorage","get").mockReturnValue({getItem:(key:string)=>{if(armed&&key===oldKey)oldReads++;return backing.getItem(key);},setItem:(key:string,value:string)=>{if(armed&&key===oldKey)oldWrites++;backing.setItem(key,value);},removeItem:backing.removeItem.bind(backing)} as Storage);
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);const confirmed=vi.fn();await act(async()=>root.render(<CountHarness onConfirmed={confirmed}/>));await click(container,"Count");for(let n=0;n<100&&send.mock.calls.length===0;n++)await act(async()=>{await new Promise(resolve=>setTimeout(resolve,2));});expect(send).toHaveBeenCalledTimes(1);
 const raw=backing.getItem(oldKey);await act(async()=>root.render(<CountHarness data={{...workspace,actorUserId:id(95),scope:{actorId:id(96),tenantId:id(97),venueId:id(98)}}} onConfirmed={confirmed}/>));armed=true;
 await act(async()=>settle({kind:"confirmed",receipt:{version:1,kind:"count_session",sessionId:id(50),operationKey:id(91),scope,cutoff:"2026-10-15T00:00:00Z",bottles:[bottle],lots:[]}}));
 expect(oldReads).toBe(0);expect(oldWrites).toBe(0);expect(backing.getItem(oldKey)).toBe(raw);expect(confirmed).not.toHaveBeenCalled();expect(container.textContent).toContain("busy:false");
});

it("presents each journal with its exact minted immutable snapshot through load and settlement",async()=>{
 const observed:Array<Pick<ReturnType<typeof usePhysicalOperation>,"journal"|"snapshot">>=[];
 function Capture(){const op=usePhysicalOperation(workspace,"service",()=>{});const {journal,snapshot}=op;useEffect(()=>{observed.push({journal,snapshot});},[journal,snapshot]);return <button onClick={()=>void op.submit(first)}>Send</button>;}
 let settle!:(value:TransportOutcome)=>void;send.mockImplementation(()=>new Promise<TransportOutcome>(resolve=>{settle=resolve;}));
 const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);await act(async()=>root.render(<Capture/>));
 const empty=observed[observed.length-1]!;expect(empty.snapshot?.raw).toBeNull();expect(empty.snapshot?.journal).toBe(empty.journal);assertPhysicalSnapshot(localStorage,empty.snapshot!);
 await act(async()=>container.querySelector<HTMLButtonElement>("button")!.click());const pending=observed[observed.length-1]!;expect(pending.snapshot?.journal).toBe(pending.journal);expect(pending.journal?.status).toBe("uncertain");expect(Object.isFrozen(pending.snapshot)).toBe(true);assertPhysicalSnapshot(localStorage,pending.snapshot!);
 await act(async()=>settle({kind:"confirmed",receipt:receipt(first)}));const confirmed=observed[observed.length-1]!;expect(confirmed.snapshot?.journal).toBe(confirmed.journal);expect(confirmed.journal?.status).toBe("confirmed");assertPhysicalSnapshot(localStorage,confirmed.snapshot!);expect(()=>assertPhysicalSnapshot(localStorage,pending.snapshot!)).toThrow("journal_changed");
});


describe("workspace visibility lease invalidates physical dispatch", () => {
  let operation: ReturnType<typeof usePhysicalOperation>;
  function Capture({ channel }: { channel: "count" | "service" }) {
    const current = usePhysicalOperation(workspace, channel, () => {}); useLayoutEffect(() => { operation = current; }); return <p>{String(current.busy)}</p>;
  }
  async function composed(channel: "count" | "service") {
    let resolve!: (result: StockLoad) => void;
    load.mockResolvedValueOnce({ kind: "loaded", data: workspace }).mockImplementationOnce(() => new Promise<StockLoad>(done => { resolve = done; }));
    const container=document.createElement("div");document.body.append(container);const root=createRoot(container);roots.push(root);
    await act(async()=>root.render(<StockWorkspaceLoader preserveOnRefresh>{() => <Capture channel={channel}/>}</StockWorkspaceLoader>));
    return { resolve: (result: StockLoad) => resolve(result) };
  }
  const suspend=()=>window.dispatchEvent(new CustomEvent("terroir:session-changed",{detail:{reason:"visibility"}}));
  it("blocks captured submit/clear both while hidden and after equal-identity resume without storage writes",async()=>{
    const {resolve}=await composed("service"),old=operation!;
    const write=vi.spyOn(Storage.prototype,"setItem"),remove=vi.spyOn(Storage.prototype,"removeItem");
    await act(async()=>{suspend();await old.submit(first);old.abandonRejected();});
    expect(send).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
    await act(async()=>resolve({kind:"loaded",data:workspace}));
    await act(async()=>{await old.submit(first);old.abandonRejected();});
    expect(send).not.toHaveBeenCalled();expect(write).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
    send.mockResolvedValue({kind:"uncertain"});await act(async()=>operation!.submit(first));expect(send).toHaveBeenCalledOnce();
  });
  it("never stores or sends a count whose digest began before suspension, even when it completes after resume",async()=>{
    const {resolve}=await composed("count");const old=operation!;
    let release!:(value:ArrayBuffer)=>void;
    const digest=vi.spyOn(crypto.subtle,"digest").mockImplementationOnce(()=>new Promise<ArrayBuffer>(done=>{release=done;}));
    const write=vi.spyOn(Storage.prototype,"setItem");
    const count:PhysicalRequest={version:1,actorUserId:workspace.actorUserId,scope,operationKey:id(91),action:"begin_count",command:{version:1,bottleIds:[bottle.bottleId],lotIds:[]}};
    let pending!:Promise<void>;await act(async()=>{pending=old.submit(count);});expect(digest).toHaveBeenCalledOnce();
    await act(async()=>{suspend();});await act(async()=>resolve({kind:"loaded",data:workspace}));
    await act(async()=>{release(new Uint8Array(32).buffer);await pending;});
    expect(write).not.toHaveBeenCalled();expect(send).not.toHaveBeenCalled();
  });
  it("ignores an old service acknowledgement before any recovery read or write after suspension/resume",async()=>{
    const {resolve}=await composed("service");let settle!:(value:TransportOutcome)=>void;
    send.mockImplementation(()=>new Promise<TransportOutcome>(done=>{settle=done;}));
    await act(async()=>{void operation!.submit(first);});
    await act(async()=>suspend());await act(async()=>resolve({kind:"loaded",data:workspace}));
    const reads=vi.spyOn(Storage.prototype,"getItem"),writes=vi.spyOn(Storage.prototype,"setItem");
    await act(async()=>settle({kind:"confirmed",receipt:receipt(first)}));
    expect(reads).not.toHaveBeenCalled();expect(writes).not.toHaveBeenCalled();
    expect(readPhysicalJournal(localStorage,workspace.actorUserId,scope,"service")).toMatchObject({ok:true,journal:{status:"uncertain"}});
  });
});
