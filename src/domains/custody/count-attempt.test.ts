import {describe,it,expect} from "vitest";
import {bottle,id,scope,TestStorage} from "./fixtures.test-helper";
import {countSessionSchema} from "./count-session";
import {freshCountForm} from "./count-form";
import {countRequestFromForm,countRequestMatchesForm,formForFrozenCountAttempt,observeCountActiveForm,assertCountActiveFormToken,readCountConflictSnapshot,countConflictArchiveKey,readCountConflictArchive} from "./count-attempt";
function fixture(version:1|2){const lots=[{lotId:id(30),custodyLocationId:id(31),packageCount:6,postingVersion:2},{lotId:id(30),custodyLocationId:id(33),packageCount:6,postingVersion:4}];const session=countSessionSchema.parse({version,kind:"count_session",sessionId:id(50),operationKey:id(51),cutoff:"2026-10-15T00:00:00Z",scope,bottles:[bottle],lots,...(version===2?{selector:{version:2,bottleIds:[bottle.bottleId],lotLocations:lots.map(({lotId,custodyLocationId})=>({lotId,custodyLocationId}))},display:{bottles:[{bottleId:bottle.bottleId,locationLabel:"Same",wineName:"Wine"}],lots:lots.map(l=>({...l,locationLabel:"Same",wineName:"Wine"})).map(({lotId,custodyLocationId,locationLabel,wineName})=>({lotId,custodyLocationId,locationLabel,wineName}))},replayed:false}:{})});const form=freshCountForm(id(90),session);form.openTargets[bottle.bottleId]="350";return form;}
describe("complete count command versus retained review",()=>{
 it.each([1,2] as const)("v%s blocks350ml pending versus300ml retained, with all cutoff fields bound",version=>{const original=fixture(version),request=countRequestFromForm(original,id(99)),changed={...original,openTargets:{...original.openTargets,[bottle.bottleId]:"300"}};expect(countRequestMatchesForm(original,request)).toBe(true);expect(countRequestMatchesForm(changed,request)).toBe(false);expect(formForFrozenCountAttempt(changed,request)).toEqual(original);
  for(const mutate of [(r:typeof request)=>{r.command.entries[0].expectedVersion++;},(r:typeof request)=>{r.command.entries[0].expectedRemainingMl--;},(r:typeof request)=>{r.command.entries[0].capturedCapacityMl++;},(r:typeof request)=>{r.command.sealedEntries[0].expectedPostingVersion++;},(r:typeof request)=>{r.command.sealedEntries[0].custodyLocationId=id(999);}]){const bad=structuredClone(request);mutate(bad);expect(countRequestMatchesForm(changed,bad)).toBe(false);expect(()=>formForFrozenCountAttempt(changed,bad)).toThrow();}
 });
 it("captures exact formatted observations as deeply immutable original tokens",()=>{
  const form=fixture(1),raw=JSON.stringify(form,null,2)+"\n",token=observeCountActiveForm(form,raw);
  expect(token.raw).toBe(raw);expect(Object.isFrozen(token.form.openTargets)).toBe(true);expect(()=>assertCountActiveFormToken({...token})).toThrow();
  expect(()=>observeCountActiveForm(form,JSON.stringify({...form,openTargets:{...form.openTargets,[bottle.bottleId]:"250"}}))).toThrow();
 });
 it("preserves original v1 form bytes while minting the normalized displayed form",()=>{
  const full=fixture(1),lot=full.session.lots[0],form={...full,session:{...full.session,lots:[lot]},sealedTargets:{[`${lot.lotId}:${lot.custodyLocationId}`]:"6"}};
  const raw=JSON.stringify({...form,version:1,sealedTargets:{[lot.lotId]:"6"}},null,2)+"\n";
  const token=observeCountActiveForm(form,raw);expect(token.raw).toBe(raw);expect(token.form.version).toBe(2);expect(token.form.sealedTargets).toEqual(form.sealedTargets);expect(Object.isFrozen(token.form.session.lots)).toBe(true);
 });
 it("reads only correctly bound archives without changing them",()=>{
  const form=fixture(1),request=countRequestFromForm(form,id(99)),s=new TestStorage();expect(readCountConflictSnapshot(s,form,request).raw).toBeNull();
  s.setItem(countConflictArchiveKey(form,request),"broken");expect(()=>readCountConflictArchive(s,form,request)).toThrow();expect(s.getItem(countConflictArchiveKey(form,request))).toBe("broken");
 });
});
