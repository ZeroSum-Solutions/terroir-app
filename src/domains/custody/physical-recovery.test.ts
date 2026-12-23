import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "./fixtures.test-helper";
import { canonicalServicePayload, createServiceCommand, previewServiceCommand } from "./physical-command";
import { canonicalPhysicalRequest, type PhysicalRequest } from "./physical-request";
import { clearRejectedPhysicalRequest, confirmPhysicalRequest, freezePhysicalRequest, physicalRecoveryKey,
  readPhysicalJournal, retainPhysicalOutcome,readPhysicalJournalSnapshot,assertPhysicalSnapshot,freezePhysicalSnapshot,settlePhysicalSnapshot,retainCountSnapshot,clearPhysicalSnapshot,type PhysicalSnapshot, type PhysicalJournal, type RecoveryStorage } from "./physical-recovery";

function storage(): RecoveryStorage {
  const values = new Map<string, string>();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: (key) => { values.delete(key); } };
}
function basis(saved:RecoveryStorage,current:PhysicalRequest):PhysicalJournal|null{const value=readPhysicalJournal(saved,current.actorUserId,current.scope,"service");if(!value.ok)throw new Error("fixture");return value.journal;}
function request(): Extract<PhysicalRequest,{action:"service"}> {
  const command = createServiceCommand(bottle, scope, { kind: "pour", operationKey: id(20), amountMl: 125 });
  return { version: 1, actorUserId: id(90), scope, operationKey: id(20), action: "service", command };
}
function receipt() {
  const current = request();
  if (current.action !== "service") throw new Error("fixture");
  return { version: 1, kind: "physical_service", ...scope, operationKey: current.operationKey,
    canonicalPayload: canonicalServicePayload(current.command), eventId: id(21), replayed: false,
    postState: previewServiceCommand(current.command, bottle, scope) };
}
describe("persistent exact physical attempts", () => {
  it("requires fresh begin and clear snapshots and keeps all terminal outcomes monotonic",()=>{const saved=storage(),r=request();freezePhysicalRequest(saved,"service",r,null);const old=basis(saved,r);confirmPhysicalRequest(saved,"service",r,receipt());const confirmed=basis(saved,r)!;expect(retainPhysicalOutcome(saved,"service",r,"uncertain")).toEqual({ok:true,journal:confirmed});const next={...r,operationKey:id(50),command:{...r.command,operationKey:id(50)}};expect(freezePhysicalRequest(saved,"service",next,old)).toEqual({ok:false,reason:"journal_changed"});expect(freezePhysicalRequest(saved,"service",next,confirmed).ok).toBe(true);retainPhysicalOutcome(saved,"service",next,"stale");const rejected=basis(saved,r)!;expect(retainPhysicalOutcome(saved,"service",next,"uncertain")).toEqual({ok:true,journal:rejected});expect(clearRejectedPhysicalRequest(saved,"service",r.actorUserId,scope,confirmed)).toEqual({ok:false,reason:"journal_changed"});expect(confirmPhysicalRequest(saved,"service",r,receipt())).toEqual({ok:false,reason:"operation_collision"});expect(clearRejectedPhysicalRequest(saved,"service",r.actorUserId,scope,rejected)).toEqual({ok:true,journal:null});expect(freezePhysicalRequest(saved,"service",r,confirmed)).toEqual({ok:false,reason:"journal_changed"});});
  it("keeps why an entry was refused, only on a refused one, and still reads one saved without it", () => {
    const saved = storage(), r = request(), key = physicalRecoveryKey(r.actorUserId, scope, "service"), read = () => readPhysicalJournal(saved, r.actorUserId, scope, "service");
    const open = freezePhysicalSnapshot(saved, readPhysicalJournalSnapshot(saved, r.actorUserId, scope, "service"), r);
    const refused = settlePhysicalSnapshot(saved, open, r, "stale", undefined, "SOME_CODE");
    expect(read()).toMatchObject({ ok: true, journal: { status: "stale", refusalCode: "SOME_CODE" } });
    const { refusalCode, ...plain } = refused.journal!; expect(refusalCode).toBe("SOME_CODE");
    expect(clearRejectedPhysicalRequest(saved, "service", r.actorUserId, scope, plain)).toEqual({ ok: false, reason: "journal_changed" });
    saved.setItem(key, JSON.stringify(plain)); expect(read()).toEqual({ ok: true, journal: plain });
    saved.setItem(key, JSON.stringify({ ...plain, status: "uncertain", refusalCode })); expect(read().ok).toBe(false);
  });
  it("restores the byte-identical attempt after a lost response/reload and rejects new payloads", () => {
    const saved = storage(); const current = request();
    expect(freezePhysicalRequest(saved, "service", current,basis(saved,current)).ok).toBe(true);
    expect(retainPhysicalOutcome(saved, "service", current, "uncertain").ok).toBe(true);
    const restored = readPhysicalJournal(saved, current.actorUserId, scope, "service");
    expect(restored.ok && restored.journal?.canonicalRequest).toBe(canonicalPhysicalRequest(current));
    expect(freezePhysicalRequest(saved, "service", { ...current, operationKey: id(23), command: { ...current.command, operationKey: id(23) } },basis(saved,current)))
      .toEqual({ ok: false, reason: "unresolved_operation" });
    expect(freezePhysicalRequest(saved, "service", { ...current, command: { ...current.command, amountMl: 50 } },basis(saved,current)))
      .toEqual({ ok: false, reason: "operation_collision" });
  });
  it("keeps uncertain operations forever and clears only an explicit rejected state", () => {
    const saved = storage(); const current = request();
    freezePhysicalRequest(saved, "service", current,basis(saved,current));
    retainPhysicalOutcome(saved, "service", current, "uncertain");
    expect(clearRejectedPhysicalRequest(saved, "service", current.actorUserId, scope,basis(saved,current)!)).toEqual({ ok: false, reason: "receipt_required" });
    retainPhysicalOutcome(saved, "service", current, "stale");
    expect(clearRejectedPhysicalRequest(saved, "service", current.actorUserId, scope,basis(saved,current)!)).toEqual({ ok: true, journal: null });
  });
  it("does not accept foreign actor/venue, mismatched poststate, or altered receipt payload", () => {
    const saved = storage(); const current = request(); freezePhysicalRequest(saved, "service", current,basis(saved,current));
    for (const bad of [{ ...receipt(), actorId: id(99) }, { ...receipt(), venueId: id(99) },
      { ...receipt(), postState: { ...receipt().postState, remainingMl: 274 } }, { ...receipt(), canonicalPayload: "{}" }]) {
      expect(confirmPhysicalRequest(saved, "service", current, bad)).toEqual({ ok: false, reason: "receipt_mismatch" });
    }
    expect(readPhysicalJournal(saved, id(91), scope, "service")).toEqual({ ok: true, journal: null });
    const key = physicalRecoveryKey(current.actorUserId, scope, "service");
    saved.setItem(physicalRecoveryKey(id(91), scope, "service"), saved.getItem(key)!);
    expect(readPhysicalJournal(saved, id(91), scope, "service")).toEqual({ ok: false, reason: "context_mismatch" });
  });
  it("requires a matching durable receipt before allowing another operation", () => {
    const saved = storage(); const current = request(); freezePhysicalRequest(saved, "service", current,basis(saved,current));
    expect(confirmPhysicalRequest(saved, "service", current, receipt()).ok).toBe(true);
    expect(readPhysicalJournal(saved, current.actorUserId, scope, "service").ok).toBe(true);
    expect(freezePhysicalRequest(saved, "service", { ...current, operationKey: id(23), command: { ...current.command, operationKey: id(23) } },basis(saved,current)).ok).toBe(true);
  });
  it("fails before transport when storage throws or readback loses the frozen attempt", () => {
    expect(freezePhysicalRequest(null, "service", request(),null).ok).toBe(false);
    const unavailable = { getItem: () => null, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} };
    expect(freezePhysicalRequest(unavailable, "service", request(),null).ok).toBe(false);
    const drops = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    expect(freezePhysicalRequest(drops, "service", request(),null)).toEqual({ ok: false, reason: "storage_readback_failed" });
  });
});

function transition(kind:"freeze"|"uncertain"|"digest"|"confirm"|"clear"){
 const saved=storage(),r=kind==="digest"?{version:1 as const,actorUserId:id(90),scope,operationKey:id(90),action:"begin_count" as const,command:{version:1 as const,bottleIds:[bottle.bottleId],lotIds:[]}}:request(),channel=kind==="digest"?"count" as const:"service" as const;
 let expected=readPhysicalJournalSnapshot(saved,r.actorUserId,scope,channel);expected=freezePhysicalSnapshot(saved,expected,r);
 if(kind==="confirm"||kind==="clear"||kind==="freeze")expected=settlePhysicalSnapshot(saved,expected,r,kind==="clear"?"stale":kind==="freeze"?"confirmed":"uncertain",kind==="freeze"?receipt():undefined);
 const invoke=(target:RecoveryStorage):PhysicalSnapshot=>kind==="freeze"?freezePhysicalSnapshot(target,expected,{...r,operationKey:id(50),command:{...r.command,operationKey:id(50)}}):kind==="digest"?retainCountSnapshot(target,expected,r,"a".repeat(64)):kind==="clear"?clearPhysicalSnapshot(target,expected):settlePhysicalSnapshot(target,expected,r,kind==="confirm"?"confirmed":"uncertain",kind==="confirm"?receipt():undefined);
 return {saved,expected,invoke};
}
describe("exact consuming physical journal tokens",()=>{
 for(const kind of ["freeze","uncertain","digest","confirm","clear"] as const){
  for(const ordinal of [1,2])it.each(["format","state","corrupt","remove","readfail"] as const)(`${kind} refuses%s at consuming/readback ordinal${ordinal}`,mode=>{
   const {saved,expected,invoke}=transition(kind);let reads=0,writes=0,changed:string|null=null;const target={getItem:(key:string)=>{reads++;if(reads===ordinal){if(mode==="readfail")throw new Error("refused");const current=saved.getItem(key);changed=mode==="format"?(current??"")+"\n":mode==="state"?JSON.stringify({...JSON.parse(current??expected.raw!),status:"conflict"}):mode==="corrupt"?"{corrupt":null;if(changed===null)saved.removeItem(key);else saved.setItem(key,changed);}return saved.getItem(key);},setItem:(key:string,value:string)=>{writes++;saved.setItem(key,value);},removeItem:(key:string)=>{writes++;saved.removeItem(key);}};
   if(kind==="clear"&&ordinal===2&&mode==="remove")expect(invoke(target).raw).toBeNull();else expect(()=>invoke(target)).toThrow();expect(reads).toBe(ordinal);expect(writes).toBe(ordinal===1?0:1);if(mode!=="readfail")expect(saved.getItem(expected.key)).toBe(changed);
  });
  it(`${kind} returns intended A after readback, never adopts B installed before return`,()=>{const {saved,expected,invoke}=transition(kind);let reads=0,intended:string|null=null;const other=JSON.stringify({...JSON.parse(expected.raw!),status:"conflict"});const target={getItem:(key:string)=>{reads++;const raw=saved.getItem(key);if(reads===2)saved.setItem(key,other);return raw;},setItem:(key:string,value:string)=>{intended=value;saved.setItem(key,value);},removeItem:(key:string)=>{intended=null;saved.removeItem(key);}};
   const result=invoke(target);expect(reads).toBe(2);expect(result.raw).toBe(intended);expect(result.raw).not.toBe(other);expect(Object.isFrozen(result)).toBe(true);expect(()=>assertPhysicalSnapshot(saved,result)).toThrow();expect(saved.getItem(expected.key)).toBe(other);
  });
 }
 it("rejects a forged token before reading, and deeply freezes captured journal requests",()=>{const {saved,expected}=transition("confirm");let reads=0;const target={...saved,getItem:(key:string)=>{reads++;return saved.getItem(key);}};expect(()=>assertPhysicalSnapshot(target,{...expected})).toThrow("snapshot_required");expect(reads).toBe(0);expect(Object.isFrozen(expected.journal!.request.command)).toBe(true);expect(()=>{expected.journal!.status="conflict";}).toThrow();});
});

it("withholds arbitrary storage/parser text from compatibility failure reasons",()=>{const target={getItem:()=>{throw new Error("PRIVATE_SYNTHETIC_CAPTURE");},setItem:()=>{},removeItem:()=>{}};expect(freezePhysicalRequest(target,"service",request(),null)).toEqual({ok:false,reason:"storage_unavailable"});});
