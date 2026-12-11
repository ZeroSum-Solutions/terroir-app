import {describe,it,expect} from "vitest";
import {mappingCatalogSchema,mappingRequestSchema,matchesMappingReceipt,recipeTerm} from "./mapping-contract";
import {assessPosMapping,convertPosMapping} from "./mapping-resolution";
import {parsePosCsvV2} from "./import-v2-csv";
import {mappingCatalog,mappingRequest,mappingReceipt,firstMapping,secondMapping,v2Csv,id} from "./mapping.fixtures.test-helper";
const source=parsePosCsvV2(v2Csv)[0];
describe("exact immutable synthetic item mapping",()=>{
 it.each([["1","150","1",150],["2","150","1",300],["3","100","3",100],["1000000","3","100",30000],["1","1","1",1],["1","30000","1",30000]])("converts %s * %s / %s exactly",(q,n,d,ml)=>expect(convertPosMapping(q,n,d)).toBe(ml));
 it.each([["1","1","3"],["1","30001","1"],["0","1","1"],["-1","150","1"],["1.0","150","1"],["1e2","150","1"],["01","150","1"],["1000001","1","1"],["1","1","0"],["1","-1","1"],["1","2147483648","1"],["1000000","2147483647","1"],["1","1","2147483648"],["1","x","1"]])("refuses unsupported quantity/recipe %s %s %s",(q,n,d)=>expect(()=>convertPosMapping(q,n,d)).toThrow());
 it("uses commercial instant and derived [from,to) endpoints without choosing by array order",()=>{
  expect(assessPosMapping(source,mappingCatalog)).toMatchObject({kind:"ready",version:{versionId:firstMapping.versionId},quantityMl:300});
  expect(assessPosMapping({...source,occurredAt:firstMapping.effectiveTo!},mappingCatalog)).toMatchObject({kind:"ready",version:{versionId:secondMapping.versionId},quantityMl:250});
  expect(assessPosMapping({...source,occurredAt:"2026-09-30T23:59:59Z"},mappingCatalog).kind).toBe("abstain");
  expect(assessPosMapping(source,{...mappingCatalog,versions:[secondMapping,firstMapping]})).toEqual(assessPosMapping(source,mappingCatalog));
 });
 it.each(["open_item","special_request","unknown"] as const)("abstains for %s even with a matching stable key",sourceItemKind=>expect(assessPosMapping({...source,sourceItemKind},mappingCatalog).kind).toBe("abstain"));
 it("never resolves by repeated label, sale event ID, package identity or case-folded unit/key",()=>{
  for(const patch of [{sourceItemId:""},{sourceItemId:"Repeated wine"},{sourceItemId:source.sourceEventId},{sourceItemId:id(16)},{sourceItemId:"item-a"},{unit:"GLASS"},{unit:"bottle"},{occurredAt:"2026-10-10T12:00:00+00:00"}])expect(assessPosMapping({...source,...patch},mappingCatalog).kind).toBe("abstain");
  const differentEvent={...source,sourceEventId:"another-sale"};expect(assessPosMapping(differentEvent,mappingCatalog).kind).toBe("ready");expect(assessPosMapping(source,mappingCatalog,true).kind).toBe("abstain");
 });
 it("refuses ambiguous/missing versions, forged ends, ordinal gaps and foreign series identity",()=>{
  for(const versions of [[firstMapping],[firstMapping,{...secondMapping,effectiveFrom:firstMapping.effectiveFrom}],[firstMapping,{...secondMapping,ordinal:3}],[firstMapping,{...secondMapping,seriesId:id(900)}],[firstMapping,{...secondMapping,sourceItemId:"other"}],[firstMapping,{...secondMapping,versionId:firstMapping.versionId}]]){
   expect(mappingCatalogSchema.safeParse({...mappingCatalog,versions}).success).toBe(false);expect(assessPosMapping(source,{...mappingCatalog,versions}).kind).toBe("abstain");}
 });
 it("binds append review to exact prior head, package, recipe and evidence in the receipt",()=>{
  const receipt=mappingReceipt();expect(matchesMappingReceipt(mappingRequest,receipt)).toBe(true);
  expect(matchesMappingReceipt(mappingRequest,{...receipt,command:{...receipt.command,expectedHeadVersionId:id(900)}})).toBe(false);
  expect(mappingRequestSchema.safeParse({...mappingRequest,command:{...mappingRequest.command,sourceItemId:"",sourceNamespace:"toast"}}).success).toBe(false);
  expect(recipeTerm.safeParse("fractional").success).toBe(false);expect(JSON.stringify(mappingCatalog.versions[0])).toContain(firstMapping.effectiveTo!);
 });
});
