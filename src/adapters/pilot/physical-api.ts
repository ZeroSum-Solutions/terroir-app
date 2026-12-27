import { readPilotJson, pilotBodyResponse } from "@/lib/pilot/request-body";
import type { ReceivingDb } from "./receiving-catalog";
import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { custodyScopeSchema, sameScope } from "@/domains/custody/contract";
import { canonicalPhysicalRequest, physicalRequestSchema, type PhysicalRequest } from "@/domains/custody/physical-request";
import { commitPhysicalRequest, PhysicalLedgerError } from "./physical-ledger";
import { noteFailure } from "@/lib/observability/note-failure";

export async function physicalContext(request: Request) {
  const client: ReceivingDb = await createClient();
  const resolution = await resolvePilotScope(request, client);
  if (resolution.kind === "response") return { kind: "response", response: resolution.response } as const;
  const scope = custodyScopeSchema.parse({ actorId: resolution.actorId, tenantId: resolution.context.businessId, venueId: resolution.context.venueId });
  return { kind: "resolved", client, scope, actorUserId: resolution.actorUserId, context: resolution.context } as const;
}
function errorResponse(error: unknown) {
  noteFailure(error, error instanceof PhysicalLedgerError && error.code === null ? "PHYSICAL_UNAVAILABLE" : null);
  if (!(error instanceof PhysicalLedgerError)) return pilotJson("Stock is temporarily unavailable.", 503);
  if (error.message === "PHYSICAL_PERMISSION_DENIED") return pilotJson("Pilot access is not assigned.", 403);
  const code = error.message;
  const status = code === "PHYSICAL_COMMAND_INVALID" ? 400
    : ["PHYSICAL_OPERATION_CONFLICT", "PHYSICAL_STALE_STATE", "PHYSICAL_COUNT_STALE_CUTOFF", "PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_DELIVERY_REVERSED", "PHYSICAL_INSUFFICIENT_VOLUME", "PHYSICAL_EXPLICIT_WASTE_REQUIRED", "PHYSICAL_REVERSAL_INVALID","PHYSICAL_IDENTITY_MISMATCH", "PHYSICAL_LOT_UNAVAILABLE",
      "WRITE_OFF_UNAVAILABLE", "POUR_COMP_UNAVAILABLE", "POUR_COMP_UNDONE", "POUR_COMP_EXISTS", "POUR_COMP_LINKED"].includes(code) ? 409 : 503;
  return Response.json({ code, message: status === 409 ? "This operation needs review against its original snapshot." : "The operation could not be confirmed." }, { status, headers: NO_STORE });
}
/** `accepts` narrows an allowed action further; what it turns down is refused before the ledger is reached. */
export async function physicalPost(request: Request, allowed: PhysicalRequest["action"][], accepts: (operation: PhysicalRequest) => boolean = () => true) {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const parsed = physicalRequestSchema.safeParse(await readPilotJson(request));
    if (!parsed.success || !allowed.includes(parsed.data.action) || !accepts(parsed.data)) return pilotJson("Check the operation details.", 400);
    const operation = parsed.data;
    if (operation.actorUserId !== context.actorUserId || !sameScope(operation.scope, context.scope)) {
      return pilotJson("Sign in to the original venue before retrying this operation.", 403);
    }
    const receipt = await commitPhysicalRequest(context.client, operation);
    return Response.json({ actorUserId: context.actorUserId, scope: context.scope,
      operationKey: operation.operationKey, canonicalRequest: canonicalPhysicalRequest(operation), receipt }, { headers: NO_STORE });
  } catch (error) { return pilotBodyResponse(error) ?? errorResponse(error); }
}
