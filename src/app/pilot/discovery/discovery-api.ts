import { z } from "zod";
import { limitRead,readFetch } from "@/lib/pilot/read-fetch";
import { adviceWorkspaceSchema,adviceResultSchema,recheckResultSchema,assertionReceiptSchema,adviceScopeSchema,sameAdviceScope,matchesAssertion,adviceQuery,adviceRequestSchema,recheckRequestSchema,assertionRequestSchema,type AdviceScope,type AdviceRequest,type AssertionRequest } from "@/domains/pilot/advice/contract";
import { DISCOVER_CHANGED_MESSAGE,DISCOVER_TOO_LARGE_MESSAGE } from "@/domains/pilot/advice/limits";
async function responseValue<T>(response:Response,schema:z.ZodType<T>,message:string):Promise<T>{
  const parsed=schema.safeParse(await response.json().catch(()=>null));
  if(!parsed.success)throw new Error(message);return parsed.data;
}
/** Stock past what one read returns, which trying again can't help. A request body that is too long gets the same status with other words. */
async function isTooLarge(response:Response){return response.status===413&&z.object({message:z.literal(DISCOVER_TOO_LARGE_MESSAGE)}).safeParse(await response.json().catch(()=>null)).success;}
/** The server answered and said no: signed out, no access, or no place chosen. Asking again gets the same answer. */
export class DiscoveryRefusedError extends Error {
  constructor(message:string,/** Whose stock it is, when the server checked that and only the list was too large. */readonly scope:AdviceScope|null=null){super(message);}
}
/** Signed out, or no access any more. Nothing read or typed before may stay on screen. */
export class AccessEndedError extends DiscoveryRefusedError {}
/** Said when no one place was asked for. */
export const CHOOSE_PLACE="Choose where to look in the menu, then try again.";
async function refuseWithoutAccess(response:Response,denied="This account can't see stock here. Ask an owner to check your role."){
  if(response.status===401)throw new AccessEndedError("Sign in to see the wines in stock.");if(response.status!==403)return;
  // The words must not keep the screen waiting, so a body that doesn't arrive soon is left.
  const changed=z.object({message:z.literal(DISCOVER_CHANGED_MESSAGE)}).safeParse(await limitRead(()=>response.json(),null,2000).catch(()=>null)).success;
  throw new AccessEndedError(changed?"The sign-in or place changed. Try again to load stock for the account that is signed in now.":denied);
}
/** Whether an answer is about the place that was asked for. */
function isAskedPlace(query:string,scope:AdviceScope){const params=new URLSearchParams(query);const expected=scope.venueId===null?{tenantId:scope.tenantId}:{businessId:scope.tenantId,venueId:scope.venueId};
  return ["tenantId","businessId","venueId"].every(key=>{const selected=params.getAll(key);return !selected.length||selected.length===1&&selected[0]===expected[key as keyof typeof expected];});}
export async function loadDiscovery(query:string,signal?:AbortSignal){
  const response=await readFetch(`/api/pilot/discovery${query}`,{cache:"no-store",signal});
  await refuseWithoutAccess(response);if(!response.ok){const words=response.status===413?DISCOVER_TOO_LARGE_MESSAGE:response.status>=500?"The stock list can't be read right now. Nothing has changed. Try again in a moment.":CHOOSE_PLACE;
    if(response.status>=500)throw new Error(words);
    const limit=response.status===413?z.object({message:z.literal(DISCOVER_TOO_LARGE_MESSAGE),scope:adviceScopeSchema}).safeParse(await response.json().catch(()=>null)):null;
    throw new DiscoveryRefusedError(words,limit?.success&&isAskedPlace(query,limit.data.scope)?limit.data.scope:null);}
  const value=await responseValue(response,adviceWorkspaceSchema,"The stock list couldn't be read. Try again.");
  if(!isAskedPlace(query,value.scope))throw new Error("The stock list came back for a different place. Try again.");return value;
}
export async function requestAdvice(value:AdviceRequest){
  const parsed=adviceRequestSchema.safeParse(value);if(!parsed.success)throw new Error("Check the request and the chosen wines before sending.");
  const request=parsed.data;const body=JSON.stringify(request);
  const response=await fetch(`/api/pilot/discovery/advice${adviceQuery(request.scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body});
  await refuseWithoutAccess(response);if(!response.ok)throw new Error(await isTooLarge(response)?DISCOVER_TOO_LARGE_MESSAGE:"Advice is unavailable. Your stock remains unchanged.");
  const message="Advice response does not match this request.";const result=await responseValue(response,adviceResultSchema,message);
  const sent=new Map(request.context.map(c=>[c.packageId,new Set(c.assertionIds)]));const answered=[...result.candidatePackageIds,...result.excluded.map(e=>e.packageId)];
  // Every wine sent is ranked or left out by name. Only a review because stock changed judges none of them.
  const stockChanged=result.status==="manual_review"&&result.reason==="context_changed"&&answered.length===0;
  const accountedFor=answered.every(id=>sent.has(id))&&(answered.length===sent.size||stockChanged);
  const recommended=result.packageId===null?undefined:sent.get(result.packageId);
  if(!sameAdviceScope(result.scope,request.scope)||result.requestId!==request.requestId||result.canonicalRequest!==body||!accountedFor||(result.packageId!==null&&!recommended)||!result.supportingAssertionIds.every(id=>recommended?.has(id)))throw new Error(message);return result;
}
export async function recheckWine(scope:AdviceScope,packageId:string){
  const parsed=recheckRequestSchema.safeParse({scope,packageId});if(!parsed.success)throw new Error("Choose a wine in this stock list.");
  const request=parsed.data;
  // A POST that only reads, so it can be cut short like any other read, its body included.
  const answer=await limitRead(async signal=>{
  const response=await fetch(`/api/pilot/discovery/recheck${adviceQuery(scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:JSON.stringify(request),signal});
  // A refusal is final once its status is here, so its words are read outside the limit.
  if(response.status===401||response.status===403)return response;if(!response.ok)throw new Error(await isTooLarge(response)?DISCOVER_TOO_LARGE_MESSAGE:"Availability cannot be confirmed. Try again.");
  const message="Availability response does not match this wine.";const result=await responseValue(response,recheckResultSchema,message);
  const expected=result.available?`/pilot/${scope.venueId===null?"collection":"service"}${adviceQuery(scope)}`:null;
  if(!sameAdviceScope(result.scope,scope)||result.packageId!==packageId||result.destination!==expected)throw new Error(message);return result;
  });
  if(!(answer instanceof Response))return answer;
  await refuseWithoutAccess(answer);throw new Error("Availability cannot be confirmed. Try again.");
}
const ackSchema=z.strictObject({scope:adviceScopeSchema,canonicalRequest:z.string(),receipt:assertionReceiptSchema});
export async function submitAssertion(value:AssertionRequest):Promise<{status:"confirmed";receipt:z.infer<typeof assertionReceiptSchema>}|{status:"uncertain"|"rejected";/** Set when the send was refused for want of access. Whether it was saved stays unknown. */ended?:AccessEndedError}>{try{
  const request=assertionRequestSchema.parse(value);const body=JSON.stringify(request);const response=await fetch(`/api/pilot/discovery/facts${adviceQuery(request.scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body});await refuseWithoutAccess(response,"This account can't record wine facts here. Ask an owner to check your role.");const raw:unknown=await response.json().catch(()=>null);
  if((response.status===409&&z.object({code:z.literal("assertion_rejected")}).safeParse(raw).success)||(response.status===400&&z.object({code:z.literal("assertion_invalid")}).safeParse(raw).success))return{status:"rejected"};
  if(!response.ok)return{status:"uncertain"};const p=ackSchema.safeParse(raw);return p.success&&sameAdviceScope(p.data.scope,request.scope)&&p.data.canonicalRequest===body&&matchesAssertion(request,p.data.receipt)?{status:"confirmed",receipt:p.data.receipt}:{status:"uncertain"};
}catch(e){return e instanceof AccessEndedError?{status:"uncertain",ended:e}:{status:"uncertain"};}}
