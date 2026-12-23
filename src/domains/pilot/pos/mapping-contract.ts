import {z} from "zod";
import {custodyId,custodyScopeSchema,sameScope} from "@/domains/custody/contract";
import {validPosCsvTime} from "./import-csv";
export const mappingText=(max:number)=>z.string().min(1).max(max).refine(v=>v===v.trim()&&/^[\x20-\x7e]+$/.test(v)&&!/[",]/.test(v));
export const mappingUnit=z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);
export const mappingTime=z.string().refine(validPosCsvTime);
export const recipeTerm=z.string().regex(/^[1-9][0-9]{0,9}$/).refine(v=>/^[1-9][0-9]{0,9}$/.test(v)&&BigInt(v)<=BigInt("2147483647"));
export const mappingVersionSchema=z.strictObject({seriesId:custodyId,versionId:custodyId,ordinal:z.number().int().min(1).max(10000),headVersionId:custodyId,
 sourceItemId:mappingText(200),sourceUnit:mappingUnit,packageId:custodyId,recipeNumeratorMl:recipeTerm,recipeDenominatorUnits:recipeTerm,
 effectiveFrom:mappingTime,effectiveTo:mappingTime.nullable(),reviewerActorId:custodyId,reviewedAt:z.string().datetime({offset:true}),evidence:mappingText(200)});
export type PosMappingVersion=z.infer<typeof mappingVersionSchema>;
export const mappingCatalogSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,versions:z.array(mappingVersionSchema).max(10000)}).superRefine((catalog,ctx)=>{
 const groups=new Map<string,PosMappingVersion[]>(),keys=new Map<string,string>(),ids=new Set<string>();
 for(const v of catalog.versions){const key=JSON.stringify([v.sourceItemId,v.sourceUnit]);if(ids.has(v.versionId)||keys.has(key)&&keys.get(key)!==v.seriesId)ctx.addIssue({code:"custom",message:"mapping_ambiguous"});ids.add(v.versionId);keys.set(key,v.seriesId);groups.set(v.seriesId,[...groups.get(v.seriesId)??[],v]);}
 for(const versions of groups.values()){const sorted=[...versions].sort((a,b)=>a.ordinal-b.ordinal),head=sorted[sorted.length-1];
 sorted.forEach((v,index)=>{const next=sorted[index+1];if(v.ordinal!==index+1||v.headVersionId!==head.versionId||v.sourceItemId!==head.sourceItemId||v.sourceUnit!==head.sourceUnit||v.effectiveTo!==(next?.effectiveFrom??null)||next&&Date.parse(next.effectiveFrom)<=Date.parse(v.effectiveFrom))ctx.addIssue({code:"custom",message:"mapping_interval_invalid"});});}
});
export type PosMappingCatalog=z.infer<typeof mappingCatalogSchema>;
export const mappingCommandSchema=z.strictObject({version:z.literal(1),kind:z.literal("mapping"),sourceNamespace:z.literal("synthetic_csv"),seriesId:custodyId,
 expectedHeadVersionId:custodyId.nullable(),sourceItemId:mappingText(200),sourceUnit:mappingUnit,effectiveFrom:mappingTime,packageId:custodyId,
 recipeNumeratorMl:recipeTerm,recipeDenominatorUnits:recipeTerm,evidence:mappingText(200)});
export type MappingField="sourceItemId"|"sourceUnit"|"effectiveFrom"|"packageId"|"recipeNumeratorMl"|"recipeDenominatorUnits"|"evidence";
/** What is wrong with each field, in words. Checked before anything is kept as a send, so a typing mistake never looks like a lost one. */
export function mappingProblems(draft:Record<MappingField,string|null>):Partial<Record<MappingField,string>>{
 const number="Enter a whole number from 1 to 2147483647, with no zero in front.",text="Enter up to 200 plain characters, with no commas, quotes or spaces at either end.";
 const checks:readonly [MappingField,z.ZodType,string][]=[["sourceItemId",mappingText(200),text],["sourceUnit",mappingUnit,"Enter a unit in lowercase letters, such as glass."],["effectiveFrom",mappingTime,"Enter a real UTC time like 2026-10-12T00:00:00Z."],["packageId",custodyId,"Choose an approved format."],["recipeNumeratorMl",recipeTerm,number],["recipeDenominatorUnits",recipeTerm,number],["evidence",mappingText(200),text]];
 return Object.fromEntries(checks.flatMap(([field,schema,message])=>schema.safeParse(draft[field]).success?[]:[[field,message]]));
}
export const mappingRequestSchema=z.strictObject({actorUserId:custodyId,scope:custodyScopeSchema,operationKey:custodyId,command:mappingCommandSchema});
export type PosMappingRequest=z.infer<typeof mappingRequestSchema>;
export const mappingReceiptSchema=z.strictObject({version:z.literal(1),kind:z.literal("pos_mapping"),operationKey:custodyId,tenantId:custodyId,venueId:custodyId,actorId:custodyId,
 seriesId:custodyId,versionId:custodyId,ordinal:z.number().int().min(1).max(10000),command:mappingCommandSchema,stockEffect:z.literal("none"),replayed:z.boolean()});
export type PosMappingReceipt=z.infer<typeof mappingReceiptSchema>;
export function canonicalMappingRequest(value:unknown){return JSON.stringify(mappingRequestSchema.parse(value));}
export function matchesMappingReceipt(request:PosMappingRequest,value:unknown){const p=mappingReceiptSchema.safeParse(value);return p.success&&p.data.actorId===request.scope.actorId&&p.data.tenantId===request.scope.tenantId&&p.data.venueId===request.scope.venueId&&p.data.operationKey===request.operationKey&&p.data.seriesId===request.command.seriesId&&JSON.stringify(p.data.command)===JSON.stringify(request.command);}
export function mappingContextMatches(catalog:PosMappingCatalog,user:string,scope:PosMappingCatalog["scope"]){return catalog.actorUserId===user&&sameScope(catalog.scope,scope);}
