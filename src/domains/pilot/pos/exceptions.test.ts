import {describe,it,expect} from "vitest";
import {buildPosExceptions, filterPosExceptions, actionablePosSales, matchingPosPours, POS_EXCEPTION_FILTERS} from "./exceptions";
import {exceptionWorkspace} from "./exceptions.fixtures.test-helper";
import {id} from "./fixtures.test-helper";
function available(w=exceptionWorkspace()) { const result=buildPosExceptions(w);if(result.status!=="available")throw new Error(result.reason);return result; }
describe("scoped immutable POS exception classifications",()=>{
 it("treats CSV v1/v2 as one opaque revision family while retaining exact source systems and immutable IDs",()=>{
  const w=exceptionWorkspace(),first={...w.observations[0],sourceSystem:"synthetic_csv_v1" as const,sourceRevision:"z"};
  w.observations=[first,{...first,id:id(901),sourceSystem:"synthetic_csv_v2",sourceRevision:"10"}];w.events=[];w.links=[];
  expect(available(w).counts.ambiguous_revisions).toBe(2);expect(actionablePosSales(w)).toEqual([]);
  expect(available(w).rows.map(r=>r.observation!.sourceSystem)).toEqual(["synthetic_csv_v1","synthetic_csv_v2"]);
  expect(available(w).rows.map(r=>r.observation!.id)).toEqual([first.id,id(901)]);
  w.observations[1].sourceRevision="z";expect(buildPosExceptions(w)).toMatchObject({status:"unavailable"});
 });
 it("counts unique scoped evidence, keeps commercial statuses distinct, and names each exception",()=>{
  const result=available();expect(result.counts).toEqual({all:11,unlinked_sales:2,unmatched_pours:2,reversed_links:1,ambiguous_revisions:2,commercial_status:2,undone_pours:1});
  for(const filter of POS_EXCEPTION_FILTERS)expect(filterPosExceptions(result,filter)).toHaveLength(result.counts[filter]);
  expect(filterPosExceptions(result,"reversed_links")[0].reasons.join(" ")).toContain("later undone");
  expect(filterPosExceptions(result,"commercial_status").map(r=>r.observation!.financialStatus)).toEqual(["void","refund"]);
  expect(result.rows.every(r=>r.reasons.length)).toBe(true);
 });
 it("does not wait for a sale for a pour that was given away",()=>{
  const w=exceptionWorkspace();expect(matchingPosPours(w,id(101)).map(e=>e.id)).toEqual([id(203)]);
  w.events=w.events.map(e=>e.id===id(203)?{...e,comped:true as const}:e);const result=available(w);
  expect(result.rows.find(r=>r.pour?.id===id(203)&&!r.link)?.classification).toBe("comped_pour");
  expect(result.counts).toMatchObject({all:11,unmatched_pours:1,undone_pours:1});expect(matchingPosPours(w,id(101))).toEqual([]);
  w.events=w.events.map(e=>e.id===id(203)?{...e,undone:true}:e);expect(available(w).counts.undone_pours).toBe(2);
 });
 it("never chooses latest opaque revision by numeric, lexical, occurrence or recording time",()=>{
  const w=exceptionWorkspace();w.observations=w.observations.filter(o=>o.sourceEventId==="Opaque").map((o,i)=>({...o,occurredAt:i?"2026-10-13T00:00:00Z":"2026-10-10T00:00:00Z"}));w.links=[];w.events=[];
  const result=available(w);expect(result.counts.ambiguous_revisions).toBe(2);expect(actionablePosSales(w)).toEqual([]);expect(result.rows.every(r=>r.reasons[0].includes("superseded records cannot be established"))).toBe(true);
  w.observations[1].financialStatus="refund";expect(available(w).counts.commercial_status).toBe(1);expect(actionablePosSales(w)).toEqual([]);
 });
 it("separates repeated names, distinct source systems, package IDs and physical IDs",()=>{
  const w=exceptionWorkspace();w.observations=[w.observations[0],{...w.observations[0],id:id(109),sourceSystem:"synthetic_toast",sourceRevision:"different"}];w.links=[];
  expect(available(w).counts.unlinked_sales).toBe(2);expect(new Set(available(w).rows.map(r=>r.key)).size).toBe(7);
  const keys=available(w).rows.map(r=>r.key);expect(available({...w,scope:{...w.scope,venueId:id(999)}}).rows.map(r=>r.key)).not.toEqual(keys);
 });
 it("deduplicates identical rows and offers each unlinked sale only once",()=>{
  const w=exceptionWorkspace();const before=JSON.stringify(w);const original=available(w);w.observations.push({...w.observations[0]});w.events.push({...w.events[0]});w.links.push({...w.links[0]});
  expect(available(w).counts).toEqual(original.counts);expect(actionablePosSales(w).map(o=>o.id)).toEqual([id(101),id(108)]);w.events.push({...w.events[2]});expect(matchingPosPours(w,id(101)).map(e=>e.id)).toEqual([id(203)]);expect(matchingPosPours(w,id(106))).toEqual([]);expect(JSON.stringify(exceptionWorkspace())).toBe(before);
 });
 it("sorts descending timestamp then exact identity, independent of response order and timezone spelling",()=>{
  const w=exceptionWorkspace();w.observations[0].occurredAt="2026-10-10T14:00:00+02:00";const result=available(w).rows.map(r=>r.key);
  expect(available({...w,observations:[...w.observations].reverse(),events:[...w.events].reverse(),links:[...w.links].reverse()}).rows.map(r=>r.key)).toEqual(result);
  const tie=available({...w,observations:[w.observations[0]],events:[{...w.events[2],id:id(1)}],links:[]});expect(tie.rows[0].pour!.id).toBe(id(1));
  w.events[2].occurredAt="2026-10-11T12:00:00Z";expect(available(w).rows[0].pour!.id).toBe(id(203));
 });
 it("distinguishes empty from denied/incomplete and never reports fabricated zero counts",()=>{
  const w=exceptionWorkspace();expect(available({...w,observations:[],events:[],links:[]}).counts.all).toBe(0);
  expect(buildPosExceptions({...w,permission:false})).toMatchObject({status:"unavailable"});
  expect(buildPosExceptions({...w,events:[]})).toMatchObject({status:"unavailable"});
  expect(buildPosExceptions({...w,observations:[...w.observations,{...w.observations[0],id:id(999)}]})).toMatchObject({status:"unavailable"});
  expect(buildPosExceptions({...w,observations:[...w.observations,{...w.observations[0],quantityMl:75}]})).toMatchObject({status:"unavailable"});
 });
});
