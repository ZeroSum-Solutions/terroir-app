import { describe,it,expect,vi } from "vitest";
import { readPosRecovery,savePosDraft,beginPosOperation,clearPosOperation,advancePosOutcome,emptyPosDraft,posKey,PosRecoveryDamaged,setAsideDamagedPosRecovery } from "./recovery";
import { actorUserId,scope,observe,receipt,id } from "./fixtures.test-helper";
function storage(){const map=new Map<string,string>();return{getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);}};}
/** A draft typed before the send, stored the way the form stores it. */
function seeded(state:{draft:ReturnType<typeof emptyPosDraft>},s:ReturnType<typeof storage>){expect(savePosDraft({actorUserId,scope,draft:emptyPosDraft(),journal:null},state.draft,s).status).toBe("saved");}
const keep=<T,>(draft:T)=>draft,empty=()=>emptyPosDraft();
describe("persistent scoped POS attempts",()=>{
 it("retains raw edits and immutable labels/payloads; foreign actor storage does not recover them",()=>{const s=storage();const state={actorUserId,scope,draft:{...emptyPosDraft(),sourceRef:"Unsent reference"},journal:{request:observe,label:"Original register source",status:"uncertain" as const}};expect(beginPosOperation(state,null,s)).toBeNull();seeded(state,s);expect(beginPosOperation(state,null,s)).toEqual(state);expect(readPosRecovery(actorUserId,scope,s)).toEqual(state);for(const journal of [null,{...state.journal,label:"changed"},{...state.journal,request:{...observe,operationKey:id(99)}}])expect(savePosDraft({...state,journal},state.draft,s)).toEqual({status:"changed",stored:state});expect(readPosRecovery(id(99),scope,s).journal).toBeNull();});
 it("advances only its matching journal, preserving newer unsent edits after a delayed response",()=>{const s=storage();const state={actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original",status:"uncertain" as const}};expect(beginPosOperation(state,null,s)).toEqual(state);expect(savePosDraft(state,{...state.draft,sourceEventId:"New unsent edit from another tab"},s).status).toBe("saved");const advanced=advancePosOutcome(observe,{status:"confirmed",receipt},s);expect(advanced?.draft.sourceEventId).toBe("New unsent edit from another tab");expect(advancePosOutcome(observe,{status:"uncertain"},s)?.journal?.status).toBe("confirmed");const next={...advanced!,journal:{request:{...observe,operationKey:id(98)},label:"New attempt",status:"uncertain" as const}};expect(beginPosOperation(next,advanced!.journal,s)).toEqual(next);expect(advancePosOutcome(observe,{status:"confirmed",receipt},s)).toBeNull();expect(readPosRecovery(actorUserId,scope,s).journal?.label).toBe("New attempt");});
 it("fails closed on corrupt records and mismatched confirmations without erasing stored bytes",()=>{const s=storage();const state={actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original",status:"uncertain" as const}};expect(beginPosOperation(state,null,s)).toEqual(state);expect(advancePosOutcome(observe,{status:"confirmed",receipt:{...receipt,actorId:actorUserId}},s)).toBeNull();s.setItem(posKey(actorUserId,scope),"corrupt");expect(savePosDraft(state,state.draft,s)).toEqual({status:"failed"});expect(s.getItem(posKey(actorUserId,scope))).toBe("corrupt");});
 it("treats an empty stored value as unreadable, not as nothing kept",()=>{const s=storage();expect(readPosRecovery(actorUserId,scope,s).journal).toBeNull();s.setItem(posKey(actorUserId,scope),"");expect(()=>readPosRecovery(actorUserId,scope,s)).toThrow();expect(s.getItem(posKey(actorUserId,scope))).toBe("");});
 it("preserves a late confirmation through stale autosave and rejects stale begin or clear against a newer journal",()=>{const s=storage();const old={actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Original",status:"uncertain" as const}};beginPosOperation(old,null,s);const confirmed=advancePosOutcome(observe,{status:"confirmed",receipt},s)!;expect(savePosDraft(old,{...old.draft,sourceRef:"New raw edit"},s).status).toBe("saved");expect(readPosRecovery(actorUserId,scope,s).journal).toEqual(confirmed.journal);const next={...readPosRecovery(actorUserId,scope,s),journal:{request:{...observe,operationKey:id(95)},label:"Next source",status:"uncertain" as const}};expect(beginPosOperation(next,old.journal,s)).toBeNull();expect(beginPosOperation(next,confirmed.journal,s)).not.toBeNull();expect(clearPosOperation(actorUserId,scope,confirmed.journal!,empty,s)).toBeNull();expect(advancePosOutcome(observe,{status:"uncertain"},s)).toBeNull();const nextConfirmed=advancePosOutcome(next.journal.request,{status:"confirmed",receipt:{...receipt,operationKey:id(95)}},s)!;expect(savePosDraft(old,old.draft,s).status).toBe("changed");expect(clearPosOperation(actorUserId,scope,confirmed.journal!,empty,s)).toBeNull();expect(readPosRecovery(actorUserId,scope,s)).toEqual(nextConfirmed);expect(clearPosOperation(actorUserId,scope,nextConfirmed.journal!,empty,s)?.journal).toBeNull();expect(beginPosOperation(old,confirmed.journal,s)).toBeNull();});
 it("hands back another tab's newer edit instead of writing over it, and lets a person's choice through",()=>{
  const s=storage(),blank={actorUserId,scope,draft:emptyPosDraft(),journal:null},mine={...blank.draft,packageId:id(16)};
  const theirs=savePosDraft(blank,{...blank.draft,sourceEventId:"52",quantityMl:"150"},s);if(theirs.status!=="saved")throw new Error("expected a save");
  expect(savePosDraft(blank,mine,s)).toEqual({status:"changed",stored:theirs.value});expect(readPosRecovery(actorUserId,scope,s)).toEqual(theirs.value);
  expect(savePosDraft(theirs.value,mine,s)).toEqual({status:"saved",value:{...blank,draft:mine}});
  expect(savePosDraft(blank,mine,s).status).toBe("saved");
 });
 it("doesn't start a send for a draft that isn't the stored one",()=>{
  const s=storage(),blank={actorUserId,scope,draft:emptyPosDraft(),journal:null},seen={...blank.draft,sourceEventId:"41"},journal={request:observe,label:"Till 41",status:"uncertain" as const};
  seeded({draft:{...blank.draft,sourceEventId:"43"}},s);expect(beginPosOperation({...blank,draft:seen,journal},null,s)).toBeNull();expect(readPosRecovery(actorUserId,scope,s).journal).toBeNull();
 });
 it("clears only the outcome when the draft is something else by now",()=>{
  const s=storage(),journal={request:observe,label:"Till 42",status:"uncertain" as const};beginPosOperation({actorUserId,scope,draft:emptyPosDraft(),journal},null,s);
  const saved=advancePosOutcome(observe,{status:"confirmed",receipt},s)!;savePosDraft(saved,{...saved.draft,sourceEventId:"18",quantityMl:"225"},s);
  expect(clearPosOperation(actorUserId,scope,saved.journal!,keep,s)).toMatchObject({journal:null,draft:{sourceEventId:"18",quantityMl:"225"}});
 });
 it("reports a write as failed when another tab's record replaces it at once",()=>{
  const s=storage(),blank={actorUserId,scope,draft:emptyPosDraft(),journal:null},journal={request:observe,label:"Till 42",status:"uncertain" as const};const theirs=JSON.stringify({...blank,journal:{...journal,label:"Another tab"}});
  let swap=false;const racing={setItem:(k:string,v:string)=>{s.setItem(k,v);swap=true;},getItem:(k:string)=>{const v=s.getItem(k);if(swap){swap=false;s.setItem(k,theirs);}return v;}};
  expect(beginPosOperation({...blank,journal},null,racing)).toBeNull();expect(readPosRecovery(actorUserId,scope,s).journal?.label).toBe("Another tab");
 });
});

describe("a damaged stored sales record",()=>{
 function full(){const map=new Map<string,string>();return{map,getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);},removeItem:(k:string)=>{map.delete(k);}};}
 const key=posKey(actorUserId,scope);
 it.each(["corrupt","","{}",JSON.stringify({actorUserId})])("is told apart from storage that can't be used (%j)",raw=>{
  const s=full();s.setItem(key,raw);expect(()=>readPosRecovery(actorUserId,scope,s)).toThrow(PosRecoveryDamaged);
  expect(()=>readPosRecovery(actorUserId,scope,null as never)).toThrow("storage_unavailable");
  expect(()=>readPosRecovery(actorUserId,scope,{getItem:()=>{throw new Error("blocked");},setItem:()=>{}})).not.toThrow(PosRecoveryDamaged);
 });
 it("is set aside only after a copy reads back identical, and a fresh record then reads as empty",()=>{
  const s=full();s.setItem(key,"corrupt");const done=setAsideDamagedPosRecovery(actorUserId,scope,s);
  if(done.status!=="set_aside")throw new Error("expected the record to be set aside");
  expect(done.backupKey.startsWith(`${key}:damaged:`)).toBe(true);expect(s.getItem(done.backupKey)).toBe("corrupt");expect(s.getItem(key)).toBeNull();
  expect(readPosRecovery(actorUserId,scope,s).journal).toBeNull();
 });
 it("keeps every earlier copy when two are set aside in the same instant",()=>{
  const s=full();vi.spyOn(Date,"now").mockReturnValue(1000);try{
   s.setItem(key,"first");const a=setAsideDamagedPosRecovery(actorUserId,scope,s);s.setItem(key,"second");const b=setAsideDamagedPosRecovery(actorUserId,scope,s);
   if(a.status!=="set_aside"||b.status!=="set_aside")throw new Error("expected both to be set aside");
   expect(a.backupKey).not.toBe(b.backupKey);expect(s.getItem(a.backupKey)).toBe("first");expect(s.getItem(b.backupKey)).toBe("second");
  }finally{vi.restoreAllMocks();}
 });
 it("leaves the record untouched when the copy can't be written or doesn't read back the same",()=>{
  const writes=full();writes.setItem(key,"corrupt");const refuse={...writes,setItem:()=>{throw new Error("full");}};
  expect(setAsideDamagedPosRecovery(actorUserId,scope,refuse)).toEqual({status:"failed"});expect(writes.getItem(key)).toBe("corrupt");expect([...writes.map.keys()]).toEqual([key]);
  const altered=full();altered.setItem(key,"corrupt");const garble={...altered,setItem:(k:string,v:string)=>{altered.map.set(k,k===key?v:`${v}!`);}};
  expect(setAsideDamagedPosRecovery(actorUserId,scope,garble)).toEqual({status:"failed"});expect(altered.getItem(key)).toBe("corrupt");
 });
 it("is never set aside when the record reads fine, is missing, or storage can't be used",()=>{
  const s=full();expect(setAsideDamagedPosRecovery(actorUserId,scope,s)).toEqual({status:"not_damaged"});
  seeded({draft:{...emptyPosDraft(),sourceRef:"Kept"}},s);const raw=s.getItem(key);
  expect(setAsideDamagedPosRecovery(actorUserId,scope,s)).toEqual({status:"not_damaged"});expect(s.getItem(key)).toBe(raw);expect(s.map.size).toBe(1);
  expect(setAsideDamagedPosRecovery(actorUserId,scope,null)).toEqual({status:"failed"});
  expect(setAsideDamagedPosRecovery(actorUserId,scope,{...s,getItem:()=>{throw new Error("blocked");}})).toEqual({status:"failed"});
 });
 it("removes a copy that read back wrong, and keeps every other key as it was",()=>{
  const s=full();s.setItem(key,"corrupt");const garble={...s,setItem:(k:string,v:string)=>{s.map.set(k,k===key?v:`${v}!`);}};
  expect(setAsideDamagedPosRecovery(actorUserId,scope,garble)).toEqual({status:"failed"});expect([...s.map.keys()]).toEqual([key]);
 });
 it("never sets aside a valid record that belongs to someone else's venue",()=>{
  const s=full();const foreign={actorUserId,scope:{...scope,venueId:"00000000-0000-4000-8000-0000000000ff"},draft:emptyPosDraft(),journal:null};
  s.setItem(key,JSON.stringify(foreign));expect(setAsideDamagedPosRecovery(actorUserId,scope,s)).toEqual({status:"failed"});expect(s.map.size).toBe(1);expect(s.getItem(key)).toBe(JSON.stringify(foreign));
 });
 it("sets aside a damaged value that holds a kept send, and keeps the copy exactly",()=>{
  const s=full();const raw=JSON.stringify({actorUserId,scope,draft:emptyPosDraft(),journal:{request:observe,label:"Till 42",status:"nonsense"}});
  s.setItem(key,raw);const done=setAsideDamagedPosRecovery(actorUserId,scope,s);if(done.status!=="set_aside")throw new Error("expected set aside");
  expect(s.getItem(done.backupKey)).toBe(raw);expect(s.getItem(key)).toBeNull();
 });
 it("leaves the record alone when it changes after the copy was written",()=>{
  const s=full();s.setItem(key,"corrupt");let wrote=false;const racing={...s,setItem:(k:string,v:string)=>{s.setItem(k,v);wrote=true;},getItem:(k:string)=>{if(wrote&&k===key)return"another tab";return s.getItem(k);}};
  expect(setAsideDamagedPosRecovery(actorUserId,scope,racing)).toEqual({status:"failed"});expect(s.getItem(key)).toBe("corrupt");
 });
 it("reports a failure when the record can't be removed, and keeps the copy",()=>{
  const s=full();s.setItem(key,"corrupt");const stuck={...s,removeItem:()=>{throw new Error("blocked");}};
  expect(setAsideDamagedPosRecovery(actorUserId,scope,stuck)).toEqual({status:"failed"});expect(s.getItem(key)).toBe("corrupt");expect([...s.map.values()]).toEqual(["corrupt","corrupt"]);
 });
 it("never overwrites an earlier copy, even when the clock and the random part repeat",()=>{
  const s=full();vi.spyOn(Date,"now").mockReturnValue(1000);vi.spyOn(Math,"random").mockReturnValue(0.5);try{
   s.setItem(key,"first");const a=setAsideDamagedPosRecovery(actorUserId,scope,s);s.setItem(key,"second");const b=setAsideDamagedPosRecovery(actorUserId,scope,s);
   if(a.status!=="set_aside")throw new Error("expected set aside");expect(s.getItem(a.backupKey)).toBe("first");expect(b).toEqual({status:"failed"});expect(s.getItem(key)).toBe("second");expect(s.map.size).toBe(2);
  }finally{vi.restoreAllMocks();}
 });
});
