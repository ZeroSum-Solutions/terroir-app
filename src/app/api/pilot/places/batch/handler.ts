import { BatchCommandError, commitBatch } from "@/adapters/pilot/batch-move";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { batchRequestSchema, canonicalBatchRequest } from "@/domains/custody/batch-move";
import { sameScope } from "@/domains/custody/contract";
import { noteFailure } from "@/lib/observability/note-failure";
import { pilotBodyResponse, readPilotJson } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

const STATUS = { batch_denied: 403, batch_review_required: 409, batch_rejected: 409 } as const;

/** POST /api/pilot/places/batch: set up many lots, or move many sealed bottles, in one step. */
export async function postPlacesBatch(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const parsed = batchRequestSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Check the bottles and places in this request.", 400);
    const operation = parsed.data;
    if (operation.actorUserId !== context.actorUserId || !sameScope(operation.scope, context.scope)) return pilotJson("Return to the original account and venue.", 403);
    const receipt = await commitBatch(context.client, operation);
    return Response.json({ actorUserId: context.actorUserId, scope: context.scope, canonicalRequest: canonicalBatchRequest(operation), receipt }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    const body = pilotBodyResponse(error);
    if (body) return body;
    if (error instanceof BatchCommandError && error.code !== "batch_uncertain") return Response.json({ code: error.code }, { status: STATUS[error.code], headers: NO_STORE });
    return pilotJson("We couldn’t confirm this was recorded. Send the same request again.", 503);
  }
}
