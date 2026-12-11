import { z } from "zod";
import { adviceWorkspaceSchema,adviceResultSchema,recheckResultSchema,assertionReceiptSchema,adviceScopeSchema,sameAdviceScope,matchesAssertion,adviceQuery,adviceRequestSchema,recheckRequestSchema,assertionRequestSchema,type AdviceScope,type AdviceRequest,type AssertionRequest } from "@/domains/pilot/advice/contract";
async function responseValue<T>(response:Response,schema:z.ZodType<T>,message:string):Promise<T>{
  const parsed=schema.safeParse(await response.json().catch(()=>null));
  if(!parsed.success)throw new Error(message);return parsed.data;
}
export async function loadDiscovery(query:string,signal?:AbortSignal){
  const response=await fetch(`/api/pilot/discovery${query}`,{cache:"no-store",signal});
  if(!response.ok)throw new Error(response.status===401?"Sign in to view your stock.":response.status===403?"Stock access is not assigned.":"Choose an authorized workspace in navigation, then retry.");
  const value=await responseValue(response,adviceWorkspaceSchema,"Stock data could not be verified. Retry discovery.");
  const params=new URLSearchParams(query);const expected=value.scope.venueId===null?{tenantId:value.scope.tenantId}:{businessId:value.scope.tenantId,venueId:value.scope.venueId};
  for(const key of ["tenantId","businessId","venueId"]){const selected=params.getAll(key);if(selected.length&&(selected.length!==1||selected[0]!==expected[key as keyof typeof expected]))throw new Error("Stock response does not match the requested workspace.");}return value;
}
export async function requestAdvice(value:AdviceRequest){
  const parsed=adviceRequestSchema.safeParse(value);if(!parsed.success)throw new Error("Review the request and selected wine formats before sending.");
  const request=parsed.data;const body=JSON.stringify(request);
  const response=await fetch(`/api/pilot/discovery/advice${adviceQuery(request.scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body});
  if(!response.ok)throw new Error("Advice is unavailable. Your stock remains unchanged.");
  const message="Advice response does not match this request.";const result=await responseValue(response,adviceResultSchema,message);
  const sent=new Set(request.context.map(c=>c.packageId));
  if(!sameAdviceScope(result.scope,request.scope)||result.requestId!==request.requestId||result.canonicalRequest!==body||!result.candidatePackageIds.every(id=>sent.has(id))||(result.packageId!==null&&!sent.has(result.packageId)))throw new Error(message);return result;
}
export async function recheckWine(scope:AdviceScope,packageId:string){
  const parsed=recheckRequestSchema.safeParse({scope,packageId});if(!parsed.success)throw new Error("Choose an available wine in your current workspace.");
  const request=parsed.data;const response=await fetch(`/api/pilot/discovery/recheck${adviceQuery(scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(request)});
  if(!response.ok)throw new Error("Availability cannot be confirmed. Try again.");
  const message="Availability response does not match this wine.";const result=await responseValue(response,recheckResultSchema,message);
  const expected=result.available?`/pilot/${scope.venueId===null?"collection":"service"}${adviceQuery(scope)}`:null;
  if(!sameAdviceScope(result.scope,scope)||result.packageId!==packageId||result.destination!==expected)throw new Error(message);return result;
}
const ackSchema=z.strictObject({scope:adviceScopeSchema,canonicalRequest:z.string(),receipt:assertionReceiptSchema});
export async function submitAssertion(value:AssertionRequest):Promise<{status:"confirmed";receipt:z.infer<typeof assertionReceiptSchema>}|{status:"uncertain"|"rejected"}>{try{
  const request=assertionRequestSchema.parse(value);const body=JSON.stringify(request);const response=await fetch(`/api/pilot/discovery/facts${adviceQuery(request.scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body});const raw:unknown=await response.json().catch(()=>null);
  if((response.status===409&&z.object({code:z.literal("assertion_rejected")}).safeParse(raw).success)||(response.status===400&&z.object({code:z.literal("assertion_invalid")}).safeParse(raw).success))return{status:"rejected"};
  if(!response.ok)return{status:"uncertain"};const p=ackSchema.safeParse(raw);return p.success&&sameAdviceScope(p.data.scope,request.scope)&&p.data.canonicalRequest===body&&matchesAssertion(request,p.data.receipt)?{status:"confirmed",receipt:p.data.receipt}:{status:"uncertain"};
}catch{return{status:"uncertain"};}}
