import {afterEach, describe, expect, it, vi} from "vitest";
import {readFileSync} from "node:fs";
import {z} from "zod";
import {canonicalPhysicalRequest, physicalRequestSchema} from "@/domains/custody/physical-request";
import {readPhysicalJournalSnapshot, type RecoveryStorage} from "@/domains/custody/physical-recovery";
import {prepareCountDispatch, countDispatchCurrent} from "@/domains/custody/count-dispatch";
import {canonicalVenuePlaceRequest, venuePlaceRequestSchema} from "@/domains/custody/venue-place-contract";
import {canonicalMappingRequest, mappingRequestSchema} from "@/domains/pilot/pos/mapping-contract";
import {canonicalPosImportRequest, posImportRequestSchema} from "@/domains/pilot/pos/import-contract";
import {canonicalPosImportV2Request, posImportV2RequestSchema} from "@/domains/pilot/pos/import-v2-contract";
import {receiptSubmissionSchema} from "@/domains/pilot/receiving/review-draft";
import {sendPhysicalRequest} from "@/app/pilot/service/physical-client-api";
import {submitVenuePlace} from "@/app/pilot/service/venue-places-api";
import {submitMapping, submitPosImportV2} from "@/app/pilot/count/pos-mappings-api";
import {submitPosImport} from "@/app/pilot/count/pos-import-api";
import {submitReceipt} from "@/app/pilot/receiving/receiving-api";

const profiles=z.enum(["C3","C4","C5_mapping","C5_import","C6_create","C6_move","C8","C9","C10"]);
const operation=z.object({path:z.array(z.union([z.string(),z.number().int()])),action:z.enum(["set","delete"]),value:z.unknown()});
const mutation=operation.extend({name:z.string(),clientAccepts:z.boolean(),harnessAccepts:z.boolean(),changes:z.array(operation).optional()});
const caseSchema=z.object({profile:profiles,request:z.unknown(),ack:z.unknown(),mutations:z.array(mutation)});
const corpus=z.object({version:z.literal(1),syntheticOnly:z.literal(true),cases:z.array(caseSchema),
  canonicalSamples:z.array(z.object({profile:profiles,request:z.unknown(),canonical:z.string()}))})
  .parse(JSON.parse(readFileSync("scripts/local/next-ten/auth_http_wire_vectors.json","utf8")));
type Profile=z.infer<typeof profiles>;
type Case=z.infer<typeof caseSchema>;
type Operation=z.infer<typeof operation>;
function object(value:unknown):Record<string,unknown>{
  if(typeof value!=="object"||value===null)throw new Error("Invalid synthetic vector object");
  return value as Record<string,unknown>;
}
function change(value:unknown,item:Operation):void{
  let current=value;
  for(const key of item.path.slice(0,-1))current=object(current)[String(key)];
  const key=item.path[item.path.length-1];
  if(item.action==="delete"){
    if(Array.isArray(current)&&typeof key==="number")current.splice(key,1);
    else delete object(current)[String(key)];
  }else object(current)[String(key)]=structuredClone(item.value);
}
function mutated(value:unknown,item:z.infer<typeof mutation>){
  const copy=structuredClone(value);change(copy,item);
  for(const delta of item.changes??[])change(copy,delta);
  return copy;
}
function acknowledgement(row:Case,replay:boolean){
  const result=structuredClone(row.ack),receipt=object(object(result).receipt);
  if("replayed" in receipt)receipt.replayed=replay;
  return result;
}
function canonical(profile:Profile,input:unknown):string{
  if(profile==="C3"||profile==="C10")return canonicalPhysicalRequest(input);
  if(profile.startsWith("C6"))return canonicalVenuePlaceRequest(input);
  if(profile==="C5_mapping")return canonicalMappingRequest(input);
  if(profile==="C4")return canonicalPosImportRequest(input);
  if(profile==="C5_import")return canonicalPosImportV2Request(input);
  return JSON.stringify(receiptSubmissionSchema.parse(input));
}
function storage():RecoveryStorage{
  const values=new Map<string,string>();
  return {getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value);},removeItem:key=>{values.delete(key);}};
}
async function accepted(row:Case,responseBody:unknown):Promise<boolean>{
  const fetcher=vi.fn(async()=>Response.json(responseBody));vi.stubGlobal("fetch",fetcher);
  let result:boolean;
  if(row.profile==="C3"||row.profile==="C10"){
    const request=physicalRequestSchema.parse(row.request);
    if(row.profile==="C10"){
      const store=storage(),expected=readPhysicalJournalSnapshot(store,request.actorUserId,request.scope,"count");
      const body=canonicalPhysicalRequest(request);
      const token=await prepareCountDispatch(store,request,expected,candidate=>canonicalPhysicalRequest(candidate)===body);
      const outcome=await sendPhysicalRequest(token.request,{token,guard:()=>countDispatchCurrent(store,token,()=>canonicalPhysicalRequest(token.request)===body)});
      result=outcome.kind==="confirmed";
    }else result=(await sendPhysicalRequest(request)).kind==="confirmed";
  }else if(row.profile.startsWith("C6")){
    const request=venuePlaceRequestSchema.parse(row.request),body=canonicalVenuePlaceRequest(request);
    result=(await submitVenuePlace(request,candidate=>candidate===body)).status==="confirmed";
  }else if(row.profile==="C5_mapping"){
    const request=mappingRequestSchema.parse(row.request),body=canonicalMappingRequest(request);
    result=(await submitMapping(request,candidate=>candidate===body)).status==="confirmed";
  }else if(row.profile==="C4"){
    const request=posImportRequestSchema.parse(row.request),body=canonicalPosImportRequest(request);
    result=(await submitPosImport(request,candidate=>candidate===body)).status==="confirmed";
  }else if(row.profile==="C5_import"){
    const request=posImportV2RequestSchema.parse(row.request),body=canonicalPosImportV2Request(request);
    result=(await submitPosImportV2(request,candidate=>candidate===body)).status==="confirmed";
  }else{
    const scope=z.object({actorUserId:z.string(),businessId:z.string(),businessName:z.string(),venueId:z.string(),venueName:z.string(),role:z.string()}).parse(object(row.ack).scope);
    result=(await submitReceipt(scope,receiptSubmissionSchema.parse(row.request))).kind==="recorded";
  }
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(expect.any(String),expect.objectContaining({method:"POST"}));
  return result;
}
afterEach(()=>vi.unstubAllGlobals());
describe("actual production acknowledgement consumer differential",()=>{
  it("covers exactly nine profiles and preserves explicit stricter harness labels",()=>{
    expect(new Set(corpus.cases.map(row=>row.profile))).toEqual(new Set(profiles.options));
    expect(corpus.cases.flatMap(row=>row.mutations).filter(item=>item.clientAccepts&&!item.harnessAccepts).length).toBeGreaterThan(0);
  });
  for(const sample of corpus.canonicalSamples)it(`${sample.profile} exact production canonical serialization`,()=>{
    expect(canonical(sample.profile,sample.request)).toBe(sample.canonical);
  });
  for(const row of corpus.cases)it(`${row.profile} real client initial/replay and complete negative matrix`,async()=>{
    for(const replay of [false,true]){
      const ack=acknowledgement(row,replay);
      expect(await accepted(row,ack)).toBe(true);
      for(const item of row.mutations){
        expect(await accepted(row,mutated(ack,item)),`${row.profile} replay=${replay} ${item.name}`).toBe(item.clientAccepts);
      }
    }
  });
});
