import { posWorkspaceSchema,posRequestSchema,posAcknowledgementSchema,matchesPosAcknowledgement,canonicalPosRequest,type PosRequest } from "@/domains/pilot/pos/contract";
import { POS_TOO_LARGE_MESSAGE } from "@/domains/pilot/pos/period";
import { z } from "zod";
import { custodyScopeSchema,sameScope,type CustodyScope } from "@/domains/custody/contract";
import { readFetch } from "@/lib/pilot/read-fetch";
export function posQuery(scope:CustodyScope){return`?businessId=${scope.tenantId}&venueId=${scope.venueId}`;}
/** Access was checked and allowed, but these dates hold more records than one read returns. */
export class PosTooLarge extends Error{constructor(){super(POS_TOO_LARGE_MESSAGE);}}
/** This account may not see these sales now, so nothing read before may stay on screen. */
export class PosRefused extends Error{constructor(){super(SALES_REFUSED);}}
/** A refusal doesn’t say which of these changed, and a sale may have been sent before it. */
export const SALES_REFUSED="Sales records can’t be shown now. Your sign-in, venue or access may have changed. Check earlier sales before you enter one again.";
const refusal=(status:number)=>status===401||status===403;
const namedSchema=z.object({actorUserId:z.string(),scope:custodyScopeSchema});
/** Whether an answer names who it is for, and whether that is this account and venue. */
function answersFor(raw:unknown,actorUserId:string,scope:CustodyScope){const who=namedSchema.safeParse(raw);return!who.success?"nobody":who.data.actorUserId===actorUserId&&sameScope(who.data.scope,scope)?"us":"someone else";}
export async function loadPos(actorUserId:string,scope:CustodyScope,signal?:AbortSignal,until:string|null=null){const r=await readFetch(`/api/pilot/pos${posQuery(scope)}${until?`&until=${encodeURIComponent(until)}`:""}`,{cache:"no-store",signal});if(refusal(r.status))throw new PosRefused();if(!r.ok&&r.status!==413)throw new Error("Sales records couldn’t be loaded. Try again.");
 const raw:unknown=await(r.ok?r.json():r.json().catch(()=>null)),who=answersFor(raw,actorUserId,scope);if(who==="someone else")throw new PosRefused();if(!r.ok)throw who==="us"?new PosTooLarge():new Error(POS_TOO_LARGE_MESSAGE);return posWorkspaceSchema.parse(raw);}
export async function submitPos(value:PosRequest):Promise<{status:"confirmed";receipt:z.infer<typeof posAcknowledgementSchema>["receipt"]}|{status:"uncertain"|"rejected"}|{status:"refused"}>{try{const request=posRequestSchema.parse(value);const r=await fetch(`/api/pilot/pos${posQuery(request.scope)}`,{method:"POST",cache:"no-store",headers:{"Content-Type":"application/json"},body:canonicalPosRequest(request)});if(refusal(r.status))return{status:"refused"};const raw:unknown=await r.json().catch(()=>null);if(r.ok&&answersFor(raw,request.actorUserId,request.scope)==="someone else")return{status:"refused"};if(r.status===409&&z.object({code:z.literal("pos_rejected")}).safeParse(raw).success||r.status===400&&z.object({code:z.literal("pos_invalid")}).safeParse(raw).success)return{status:"rejected"};if(!r.ok||!matchesPosAcknowledgement(request,raw))return{status:"uncertain"};return{status:"confirmed",receipt:posAcknowledgementSchema.parse(raw).receipt};}catch{return{status:"uncertain"};}}
