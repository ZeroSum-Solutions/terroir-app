import {describe,it,expect} from "vitest";
import {bottle,id,scope,TestStorage} from "@/domains/custody/fixtures.test-helper";
import {freshCountForm,countFormKey} from "@/domains/custody/count-form";
import {countSessionSchema} from "@/domains/custody/count-session";
import {countRequestFromForm,observeCountActiveForm,readCountConflictSnapshot} from "@/domains/custody/count-attempt";
import {freezePhysicalRequest,readPhysicalJournalSnapshot} from "@/domains/custody/physical-recovery";
import {countLines,retainCountReview,readCountReviewSnapshot,readCountReviews} from "./count-progress";
import {captureFrozenCountPrestate,recoverFrozenCount} from "./count-frozen-recovery";
function fixture(version:1|2=2,formatted=false){
 const lot={lotId:id(30),custodyLocationId:id(31),packageCount:6,postingVersion:2};
 const session=countSessionSchema.parse({version,kind:"count_session",sessionId:id(50),operationKey:id(51),cutoff:"2026-10-15T00:00:00Z",scope,bottles:[bottle],lots:[lot],...(version===2?{selector:{version:2,bottleIds:[bottle.bottleId],lotLocations:[{lotId:lot.lotId,custodyLocationId:lot.custodyLocationId}]},display:{bottles:[{bottleId:bottle.bottleId,locationLabel:"Same",wineName:"Wine"}],lots:[{lotId:lot.lotId,custodyLocationId:lot.custodyLocationId,locationLabel:"Same",wineName:"Wine"}]},replayed:false}:{})});
 const original=freshCountForm(id(90),session);original.openTargets[bottle.bottleId]="350";
 const request=countRequestFromForm(original,id(99)),different={...original,openTargets:{...original.openTargets,[bottle.bottleId]:"300"}},s=new TestStorage(),key=countFormKey(id(90),scope);
 const raw=JSON.stringify(different,null,formatted?2:undefined)+(formatted?"\n":"");s.setItem(key,raw);
 for(const line of countLines(different,{}))retainCountReview(s,different,line.key,true);
 expect(freezePhysicalRequest(s,"count",request,null).ok).toBe(true);
 const active=observeCountActiveForm(different,raw),review=readCountReviewSnapshot(s,different),archive=readCountConflictSnapshot(s,different,request),journal=readPhysicalJournalSnapshot(s,id(90),scope,"count");
 const context={identity:[id(90),scope.actorId,scope.tenantId,scope.venueId].join(":"),generation:1};
 const token=captureFrozenCountPrestate({active,review,archive,journal,context});
 return {s,key,raw,request,original,different,context,token,reviewKey:review.key,archiveKey:archive.key};
}
const run=(f:ReturnType<typeof fixture>,storage=f.s)=>recoverFrozenCount(storage,f.token,f.context,()=>true);
describe("one coordinator with original displayed count observations",()=>{
 it.each([1,2] as const)("v%s recovers in archive/one-empty-envelope/form order and requires fresh full review",version=>{
  const f=fixture(version,true),writes:string[]=[],adapter={...f.s,getItem:f.s.getItem.bind(f.s),setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);},removeItem:f.s.removeItem.bind(f.s)};
  const result=recoverFrozenCount(adapter,f.token,f.context,()=>true);
  expect(writes).toEqual([f.archiveKey,f.reviewKey,f.key]);expect(result.active.form).toEqual(f.original);expect(result.review.reviewed).toEqual({});expect(JSON.parse(f.s.getItem(f.archiveKey)!).conflictingFormRaw).toBe(f.raw);
  expect(Object.isFrozen(f.token)).toBe(true);expect(Object.isFrozen(f.token.active.form.openTargets)).toBe(true);expect(Object.isFrozen(f.token.context)).toBe(true);expect(f.s.getItem(f.token.journal.key)).toBe(f.token.journal.raw);
 });
 it.each(["250-new-archive","350-existing-archive","review-only"] as const)("does no writes when B changes%s before stale A clicks",mode=>{
  const f=fixture();if(mode==="350-existing-archive"){run(f);f.s.setItem(f.key,f.raw);const archive=readCountConflictSnapshot(f.s,f.different,f.request);f.token=captureFrozenCountPrestate({...f.token,archive,review:readCountReviewSnapshot(f.s,f.different)});}
  const b={...f.different,openTargets:{...f.different.openTargets,[bottle.bottleId]:mode==="350-existing-archive"?"350":"250"}};
  if(mode!=="review-only")f.s.setItem(f.key,JSON.stringify(b,null,2));for(const line of countLines(b,{}))retainCountReview(f.s,b,line.key,true);
  const before={form:f.s.getItem(f.key),reviews:f.s.getItem(f.reviewKey),archive:f.s.getItem(f.archiveKey)},writes:string[]=[],reads:string[]=[];
  const adapter={getItem:(key:string)=>{reads.push(key);return f.s.getItem(key);},setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual([]);expect(f.s.getItem(f.key)).toBe(before.form);expect(f.s.getItem(f.reviewKey)).toBe(before.reviews);expect(f.s.getItem(f.archiveKey)).toBe(before.archive);
  if(mode!=="review-only")expect(reads).toEqual([f.key]);
 });
 it.each(["format","state","corrupt","remove","readfail"] as const)("refuses entry form%s before any archive or review access",mode=>{
  const f=fixture(),reads:string[]=[],writes:string[]=[];
  const changed=mode==="format"?f.raw+"\n":mode==="state"?JSON.stringify({...f.different,openTargets:{...f.different.openTargets,[bottle.bottleId]:"250"}}):mode==="corrupt"?"{bad":null;
  const adapter={getItem:(key:string)=>{reads.push(key);if(key===f.key){if(mode==="readfail")throw new Error("read refused");if(changed===null)f.s.removeItem(key);else f.s.setItem(key,changed);}return f.s.getItem(key);},setItem:(key:string)=>{writes.push(key);},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(reads).toEqual([f.key]);expect(writes).toEqual([]);expect(f.s.getItem(f.archiveKey)).toBeNull();
 });
 it.each(["form","review","journal","archive"] as const)("preserves competing%s installed after archive readback before clearing",kind=>{
  const f=fixture(),beforeReview=f.s.getItem(f.reviewKey);let wroteArchive=false;const writes:string[]=[];
  const changed=kind==="form"?JSON.stringify({...f.different,openTargets:{...f.different.openTargets,[bottle.bottleId]:"250"}}):"changed bytes";
  const target=kind==="form"?f.key:kind==="review"?f.reviewKey:kind==="journal"?f.token.journal.key:f.archiveKey;
  const adapter={getItem:(key:string)=>{const raw=f.s.getItem(key);if(wroteArchive&&key===f.archiveKey){wroteArchive=false;f.s.setItem(target,changed);}return raw;},setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);if(key===f.archiveKey)wroteArchive=true;},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual([f.archiveKey]);expect(f.s.getItem(f.reviewKey)).toBe(kind==="review"?changed:beforeReview);expect(f.s.getItem(target)).toBe(changed);
 });
 it.each(["entry","preclear"] as const)("stops on%s form read error with only completed archive work retained",stage=>{
  const f=fixture();let reads=0;const writes:string[]=[];
  const adapter={getItem:(key:string)=>{if(key===f.key&&++reads===(stage==="entry"?1:2))throw new Error("refused");return f.s.getItem(key);},setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual(stage==="entry"?[]:[f.archiveKey]);expect(f.s.getItem(f.reviewKey)).toBe(f.token.review.raw);expect(f.s.getItem(f.key)).toBe(f.raw);
 });
 it("refuses review mutation at its consuming read and form mutation before publication",()=>{
  for(const phase of ["clear","publish"] as const){const f=fixture();let archiveWritten=false,reviewWritten=false,reviewReads=0;const writes:string[]=[];
   const adapter={getItem:(key:string)=>{if(key===f.reviewKey&&archiveWritten&&!reviewWritten&&phase==="clear"){reviewReads++;f.s.setItem(key,f.token.review.raw+"\n");}if(key===f.key&&reviewWritten&&phase==="publish")f.s.setItem(key,f.raw+"\n");return f.s.getItem(key);},setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);if(key===f.archiveKey)archiveWritten=true;if(key===f.reviewKey)reviewWritten=true;},removeItem:f.s.removeItem.bind(f.s)};
   expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual(phase==="clear"?[f.archiveKey]:[f.archiveKey,f.reviewKey]);if(phase==="publish")expect(readCountReviews(f.s,f.different)).toEqual({});else expect(reviewReads).toBe(1);
  }
 });
 it("rejects obsolete identity/generation with zero reads/writes and forged/mixed/skipped phase inputs even with true guard",()=>{
  const f=fixture(),other=fixture();let touches=0;const storage={getItem:()=>{touches++;return null;},setItem:()=>{touches++;},removeItem:()=>{touches++;}};
  expect(()=>recoverFrozenCount(storage,f.token,f.context,()=>false)).toThrow();expect(()=>recoverFrozenCount(storage,f.token,{...f.context,generation:2},()=>true)).toThrow();expect(()=>recoverFrozenCount(storage,f.token,{...f.context,identity:"old actor"},()=>true)).toThrow();expect(touches).toBe(0);
  for(const bad of [{...f.token},{...f.token,review:other.token.review},{archived:f.token,empty:f.token.review},f.token.active])expect(()=>recoverFrozenCount(storage,bad as typeof f.token,f.context,()=>true)).toThrow("count_recovery_prestate_required");expect(touches).toBe(0);
  expect(()=>captureFrozenCountPrestate({...f.token,active:{...f.token.active}})).toThrow();expect(()=>captureFrozenCountPrestate({...f.token,review:{...f.token.review}})).toThrow();expect(()=>captureFrozenCountPrestate({...f.token,journal:{...f.token.journal}})).toThrow();
 });
 it("refuses unrelated context and cutoff tokens in pure capture",()=>{
  const f=fixture();expect(()=>captureFrozenCountPrestate({...f.token,context:{...f.context,identity:"other"}})).toThrow("context");
  const other=fixture(),changed={...other.different,session:{...other.different.session,sessionId:id(88)}};expect(()=>captureFrozenCountPrestate({...f.token,active:observeCountActiveForm(changed,JSON.stringify(changed))})).toThrow();
 });
 it.each(["write","readback","competing"] as const)("retains forms/reviews when archive%s is refused without adoption",mode=>{
  const f=fixture();let written=false;const writes:string[]=[];
  if(mode==="competing")f.s.setItem(f.archiveKey,"different archive");
  const adapter={getItem:(key:string)=>{if(mode==="readback"&&written&&key===f.archiveKey)return "different readback";return f.s.getItem(key);},setItem:(key:string,raw:string)=>{writes.push(key);if(mode==="write")throw new Error("archive write refused");f.s.setItem(key,raw);written=true;},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual(mode==="competing"?[]:[f.archiveKey]);expect(f.s.getItem(f.key)).toBe(f.raw);expect(f.s.getItem(f.reviewKey)).toBe(f.token.review.raw);
 });
 it.each(["format","state","corrupt","remove","readfail"] as const)("preserves completed archive/empty reviews on final form%s refusal",mode=>{
  const f=fixture();let formReads=0;const writes:string[]=[];
  const changed=mode==="format"?f.raw+"\n":mode==="state"?JSON.stringify({...f.different,openTargets:{...f.different.openTargets,[bottle.bottleId]:"250"}}):mode==="corrupt"?"{bad":null;
  const adapter={getItem:(key:string)=>{if(key===f.key&&++formReads===3){if(mode==="readfail")throw new Error("final read refused");if(changed===null)f.s.removeItem(key);else f.s.setItem(key,changed);}return f.s.getItem(key);},setItem:(key:string,raw:string)=>{writes.push(key);f.s.setItem(key,raw);},removeItem:f.s.removeItem.bind(f.s)};
  expect(()=>recoverFrozenCount(adapter,f.token,f.context,()=>true)).toThrow();expect(writes).toEqual([f.archiveKey,f.reviewKey]);expect(readCountReviews(f.s,f.different)).toEqual({});expect(f.s.getItem(f.key)).toBe(mode==="readfail"?f.raw:changed);expect(JSON.parse(f.s.getItem(f.archiveKey)!).conflictingFormRaw).toBe(f.raw);
 });

});
