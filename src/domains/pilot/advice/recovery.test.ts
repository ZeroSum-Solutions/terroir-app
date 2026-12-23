import { describe,it,expect } from "vitest";
import { readAdviceDraft,saveAdviceDraft,settleAdviceJournal,beginAdviceJournal,clearAdviceJournal,emptyAssertion,adviceStorageKey,retryHeldAdviceDraft,openAdviceDraft,withoutInheritedFacts } from "./recovery";
import { scope,assertion,receipt,id } from "./fixtures.test-helper";
function store(){const map=new Map<string,string>();return {getItem:(k:string)=>map.get(k)??null,setItem:(k:string,v:string)=>{map.set(k,v);}};}
describe("scoped immutable assertion recovery",()=>{
 it("treats old drafts as no shortlist and validates new selections without disturbing uncertainty",()=>{const storage=store();const old={scope,query:"Dinner",task:"pairing" as const,assertion:emptyAssertion(),journal:{request:assertion,label:"Original",status:"uncertain" as const}};storage.setItem(adviceStorageKey(scope),JSON.stringify(old));expect(readAdviceDraft(scope,storage).selectedPackageIds??[]).toEqual([]);expect(saveAdviceDraft({...old,selectedPackageIds:[id(28),id(20)]},storage)).toBe(true);expect(readAdviceDraft(scope,storage).selectedPackageIds).toEqual([id(28),id(20)]);expect(readAdviceDraft(scope,storage).journal).toEqual(old.journal);const retained=storage.getItem(adviceStorageKey(scope));expect(saveAdviceDraft({...old,selectedPackageIds:[id(20),id(20)]},storage)).toBe(false);expect(saveAdviceDraft({...old,selectedPackageIds:Array.from({length:9},(_,i)=>id(20+i))},storage)).toBe(false);expect(storage.getItem(adviceStorageKey(scope))).toBe(retained);});
 it("settles only the frozen journal while preserving edits from a reopened screen",()=>{const storage=store();const journal={request:assertion,label:"Original",status:"uncertain" as const};const d={scope,query:"First request",task:"pairing" as const,assertion:emptyAssertion(),journal};expect(saveAdviceDraft(d,storage)).toBe(true);const reopened={...d,query:"New occasion",task:"occasion" as const,assertion:{...d.assertion,sourceRef:"New source"}};expect(saveAdviceDraft(reopened,storage)).toBe(true);expect(settleAdviceJournal(journal,{status:"confirmed",receipt},storage)).toEqual({...reopened,journal:{...journal,status:"confirmed",receipt}});expect(settleAdviceJournal(journal,{status:"uncertain"},storage)?.journal?.status).toBe("confirmed");expect(saveAdviceDraft({...reopened,journal:null},storage)).toBe(true);expect(readAdviceDraft(scope,storage).journal?.status).toBe("confirmed");const confirmed=readAdviceDraft(scope,storage).journal!;expect(clearAdviceJournal(confirmed,storage)?.journal).toBeNull();expect(settleAdviceJournal(journal,{status:"confirmed",receipt},storage)?.journal).toBeNull();});
 it("does not downgrade a late confirmation on a reopened screen's next edit or clear a newer operation",()=>{const storage=store();const journal={request:assertion,label:"Original",status:"uncertain" as const};const d={scope,query:"First request",task:"pairing" as const,assertion:emptyAssertion(),journal};expect(saveAdviceDraft(d,storage)).toBe(true);const confirmed=settleAdviceJournal(journal,{status:"confirmed",receipt},storage)!;expect(saveAdviceDraft({...d,query:"Later edit"},storage)).toBe(true);expect(readAdviceDraft(scope,storage).journal).toEqual(confirmed.journal);expect(saveAdviceDraft({...d,query:"Old empty screen",journal:null},storage)).toBe(true);expect(readAdviceDraft(scope,storage).journal).toEqual(confirmed.journal);const next={...journal,request:{...assertion,operationKey:id(99)}};expect(beginAdviceJournal(d,next,storage)).toBeNull();expect(beginAdviceJournal(readAdviceDraft(scope,storage),next,storage)?.journal).toEqual(next);expect(clearAdviceJournal(confirmed.journal!,storage)?.journal).toEqual(next);expect(settleAdviceJournal(journal,{status:"confirmed",receipt},storage)?.journal).toEqual(next);});
 it("restores raw drafts and refuses to clear/change an uncertain payload, including across accounts",()=>{const storage=store();const d={scope,query:"Private dinner",task:"pairing" as const,assertion:{...emptyAssertion(),sourceRef:"Edited source"},journal:{request:assertion,label:"Original wine label",status:"uncertain" as const}};expect(saveAdviceDraft(d,storage)).toBe(true);expect(readAdviceDraft(scope,storage)).toEqual(d);expect(saveAdviceDraft({...d,journal:null},storage)).toBe(false);expect(saveAdviceDraft({...d,journal:{...d.journal,request:{...assertion,command:{...assertion.command,sourceRef:"changed"}}}},storage)).toBe(false);expect(saveAdviceDraft({...d,journal:{...d.journal,label:"Changed label"}},storage)).toBe(false);expect(readAdviceDraft({...scope,actorUserId:id(10)},storage).journal).toBeNull();});
 it("requires an exact confirmed receipt and never overwrites corrupt retained storage",()=>{const storage=store();const d={scope,query:"",task:"pairing" as const,assertion:emptyAssertion(),journal:{request:assertion,label:"Original",status:"confirmed" as const,receipt}};expect(saveAdviceDraft({...d,journal:{...d.journal,receipt:{...receipt,actorId:scope.actorUserId}}},storage)).toBe(false);expect(saveAdviceDraft(d,storage)).toBe(true);storage.setItem(adviceStorageKey(scope),"corrupt");expect(saveAdviceDraft({...d,journal:null},storage)).toBe(false);expect(storage.getItem(adviceStorageKey(scope))).toBe("corrupt");});
 it("restores a missing held journal but refuses corrupt bytes or another operation",()=>{
  const draft={scope,query:"Dinner",task:"pairing" as const,assertion:emptyAssertion(),journal:{request:assertion,label:"Original",status:"uncertain" as const}};
  const storage=store();expect(settleAdviceJournal(draft.journal,{status:"uncertain"},storage)).toBeNull();
  expect(retryHeldAdviceDraft(draft,null,storage)).toEqual(draft);
  const key=adviceStorageKey(scope);storage.setItem(key,"corrupt");expect(retryHeldAdviceDraft(draft,null,storage)).toBeNull();expect(storage.getItem(key)).toBe("corrupt");
  const newer=JSON.stringify({...draft,journal:{...draft.journal,request:{...assertion,operationKey:id(70)}}});storage.setItem(key,newer);
  expect(retryHeldAdviceDraft(draft,newer,storage)).toBeNull();expect(storage.getItem(key)).toBe(newer);
 });
 it("failed edit retry never overwrites newer edits and ordinary edits compare the reviewed draft",()=>{
  const storage=store();const original={scope,query:"Saved",task:"pairing" as const,assertion:emptyAssertion(),journal:null};expect(saveAdviceDraft(original,storage)).toBe(true);
  const basis=storage.getItem(adviceStorageKey(scope));const newer={...original,query:"Other tab"};expect(saveAdviceDraft(newer,storage)).toBe(true);
  const raw=storage.getItem(adviceStorageKey(scope));expect(retryHeldAdviceDraft({...original,query:"Held"},basis,storage)).toBeNull();
  expect(saveAdviceDraft({...original,query:"Held"},storage,original)).toBe(false);expect(storage.getItem(adviceStorageKey(scope))).toBe(raw);
  expect(beginAdviceJournal(original,{request:assertion,label:"Original",status:"uncertain"},storage)).toBeNull();expect(storage.getItem(adviceStorageKey(scope))).toBe(raw);
 });
 it("empties the form only when it still holds the facts that were saved or cleared",()=>{
  const sent={packageId:assertion.command.packageId,sourceKind:assertion.command.sourceKind,sourceRef:` ${assertion.command.sourceRef} `,observedAt:assertion.command.observedAt,grapes:"Syrah, ",style:"red",sweetness:"dry",body:"full"};
  const journal={request:assertion,label:"Original",status:"uncertain" as const};const base={scope,query:"Dinner",task:"pairing" as const,journal};
  for(const [form,kept] of [[sent,emptyAssertion()],[{...sent,grapes:"Syrah, Grenache"},{...sent,grapes:"Syrah, Grenache"}]]){const storage=store();expect(saveAdviceDraft({...base,assertion:form},storage)).toBe(true);
   expect(settleAdviceJournal(journal,{status:"confirmed",receipt},storage)).toMatchObject({query:"Dinner",assertion:kept,journal:{status:"confirmed"}});}
  const storage=store();saveAdviceDraft({...base,assertion:sent},storage);const rejected=settleAdviceJournal(journal,{status:"rejected"},storage)!;expect(rejected.assertion).toEqual(sent);
  expect(clearAdviceJournal(rejected.journal!,storage,sent)).toMatchObject({journal:null,assertion:emptyAssertion()});
  const other=store();const newer={...sent,sourceRef:"Typed in another tab"};saveAdviceDraft({...base,assertion:newer},other);const refused=settleAdviceJournal(journal,{status:"rejected"},other)!;
  expect(clearAdviceJournal(refused.journal!,other,sent)).toMatchObject({journal:null,assertion:newer});
 });
 it("restores a held edit after a late confirmation emptied the saved form",()=>{
  const sent={packageId:assertion.command.packageId,sourceKind:assertion.command.sourceKind,sourceRef:assertion.command.sourceRef,observedAt:assertion.command.observedAt,grapes:"Syrah",style:"red",sweetness:"dry",body:"full"};
  const journal={request:assertion,label:"Original",status:"uncertain" as const};const draft={scope,query:"Dinner",task:"pairing" as const,assertion:sent,journal};
  const storage=store();saveAdviceDraft(draft,storage);const basis=storage.getItem(adviceStorageKey(scope));const settled=settleAdviceJournal(journal,{status:"confirmed",receipt},storage)!;
  expect(retryHeldAdviceDraft(draft,basis,storage)).toEqual(settled);
  expect(retryHeldAdviceDraft({...draft,query:"Held edit"},basis,storage)).toEqual({...settled,query:"Held edit"});
 });
 const sentForm={packageId:assertion.command.packageId,sourceKind:assertion.command.sourceKind,sourceRef:assertion.command.sourceRef,observedAt:assertion.command.observedAt,grapes:"Syrah",style:"red",sweetness:"dry",body:"full"};
 const answered=(status:"confirmed"|"rejected")=>status==="confirmed"?{request:assertion,label:"Original",status,receipt}:{request:assertion,label:"Original",status};
 it("keeps facts typed for another wine when one wine's refusal is cleared",()=>{
  const storage=store();const typed={...sentForm,packageId:id(21),sourceRef:"Typed for another wine"};const journal=answered("rejected");
  saveAdviceDraft({scope,query:"",task:"pairing",assertion:typed,journal},storage);
  expect(clearAdviceJournal(journal,storage,typed)).toMatchObject({journal:null,assertion:typed});expect(readAdviceDraft(scope,storage).assertion).toEqual(typed);
 });
 it("lets a receipt for the same send replace a refusal, and nothing else",()=>{
  const storage=store();const journal=answered("rejected");saveAdviceDraft({scope,query:"",task:"pairing",assertion:sentForm,journal},storage);
  expect(settleAdviceJournal(journal,{status:"confirmed",receipt:{...receipt,operationKey:id(77)}},storage)?.journal?.status).toBe("rejected");
  expect(settleAdviceJournal({...journal,request:{...assertion,operationKey:id(77)}},{status:"confirmed",receipt:{...receipt,operationKey:id(77)}},storage)?.journal?.status??"rejected").toBe("rejected");
  expect(settleAdviceJournal(journal,{status:"confirmed",receipt},storage)).toMatchObject({journal:{status:"confirmed",receipt},assertion:emptyAssertion()});
  expect(settleAdviceJournal(journal,{status:"rejected"},storage)?.journal?.status).toBe("confirmed");
 });
 it("opens an older draft without the facts already sent for another wine",()=>{
  const old={scope,query:"Dinner",task:"pairing" as const,assertion:{...sentForm,packageId:id(21)},journal:answered("confirmed")};const storage=store();storage.setItem(adviceStorageKey(scope),JSON.stringify(old));
  const opened=openAdviceDraft(scope,storage);
  expect(opened.draft).toEqual({...old,assertion:{...emptyAssertion(),packageId:id(21)}});expect(storage.getItem(adviceStorageKey(scope))).toBe(opened.raw);expect(readAdviceDraft(scope,storage)).toEqual(opened.draft);
  expect(withoutInheritedFacts({...old,journal:answered("rejected")}).assertion).toEqual({...emptyAssertion(),packageId:id(21)});
 });
 it("keeps edited, refused and unanswered facts when an older draft opens",()=>{
  const base={scope,query:"",task:"pairing" as const};
  for(const kept of [{...base,assertion:{...sentForm,packageId:id(21),body:"light"},journal:answered("confirmed")},{...base,assertion:sentForm,journal:answered("rejected")},{...base,assertion:{...sentForm,packageId:id(21)},journal:{request:assertion,label:"Original",status:"uncertain" as const}},{...base,assertion:sentForm,journal:null}])expect(withoutInheritedFacts(kept)).toBe(kept);
 });
});
