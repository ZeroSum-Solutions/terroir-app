import type { ReceivingDb } from "./receiving-catalog";
import { ReceiptMismatchError } from "./receipt-mismatch";
import { matchesPosReceipt,posReceiptSchema,type PosRequest } from "@/domains/pilot/pos/contract";
export async function commitPos(client:ReceivingDb,request:PosRequest){const{data,error}=await client.rpc("pilot_commit_pos",{p_tenant_id:request.scope.tenantId,p_venue_id:request.scope.venueId,p_operation_key:request.operationKey,p_command:request.command});if(error)throw new Error(error.code==="42501"?"pos_denied":error.code==="22023"||error.code==="23505"&&error.message==="PHYSICAL_OPERATION_CONFLICT"?"pos_rejected":"pos_uncertain");if(!matchesPosReceipt(request,data))throw new ReceiptMismatchError("pos_uncertain");return posReceiptSchema.parse(data);}
