import { readPilotOperation } from "@/adapters/pilot/operation-lookup";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { custodyId, sameScope } from "@/domains/custody/contract";
import type { OperationLookup } from "@/domains/custody/operation-lookup";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";

/**
 * Was my entry with this key recorded? A 200 says `recorded`, which is final, or `not_recorded_yet`, which is true only
 * at that moment: the request may still be on its way. No caller may take a new key or call the entry lost on it, only
 * send the same entry again under the same key. Any other status is a failed read and says nothing about the entry.
 * Access is checked again after the read, so a session that lost it meanwhile gets a 403, not `not_recorded_yet`.
 */
export async function getOperation(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const keys = new URL(request.url).searchParams.getAll("operationKey");
    const key = custodyId.safeParse(keys[0]);
    if (keys.length !== 1 || !key.success) return pilotJson("Ask about one entry by its operation key.", 400);
    const answer = await readPilotOperation(context.client, context.scope, key.data);
    const fresh = await physicalContext(request);
    if (fresh.kind === "response") return fresh.response;
    if (fresh.actorUserId !== context.actorUserId || !sameScope(fresh.scope, context.scope)) return pilotJson("Venue access changed. Check the entry again.", 403);
    const body: OperationLookup = { version: 1, actorUserId: context.actorUserId, scope: context.scope, operationKey: key.data, answer };
    return Response.json(body, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("This entry can't be checked right now.", 503);
  }
}
