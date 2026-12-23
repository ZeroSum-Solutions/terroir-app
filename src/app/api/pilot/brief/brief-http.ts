import { readCoveringGrants } from "@/adapters/agents/context/grants";
import { readBrief, type BriefAccess } from "@/adapters/pilot/brief";
import { physicalContext } from "@/adapters/pilot/physical-api";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { briefResponseSchema } from "@/domains/agents/brief";
import { sameScope, type CustodyScope } from "@/domains/custody/contract";
import { reportFailure } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

async function readAccess(client: ReceivingDb, scope: CustodyScope): Promise<BriefAccess> {
  const grants = await readCoveringGrants(client, { actorId: scope.actorId, businessId: scope.tenantId, venueId: scope.venueId });
  return {
    reconcilePos: grants.some((grant) => grant.can_reconcile_pos),
    service: grants.some((grant) => grant.can_service),
    count: grants.some((grant) => grant.can_count),
    stockLevels: grants.some((grant) => grant.can_view_catalog && grant.can_manage_places),
  };
}

/**
 * One failed source costs one card and the answer is still a 200, which the failure observer does
 * not record. So it is written here, as the failed read it is.
 */
const reportSourceFailure = (error: unknown): void => {
  reportFailure({ route: "/api/pilot/brief", operation: "GET", status: 503, error });
};

/**
 * GET /api/pilot/brief: the advice on Today, computed on this read and stored nowhere. After the
 * read, venue access and every permission the answer rests on are checked again, so access taken
 * away in between releases nothing.
 */
export async function briefRoute(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const { client, scope, actorUserId } = context;
    const access = await readAccess(client, scope);
    const brief = await readBrief(client, scope, access, () => new Date(), reportSourceFailure);
    const body = briefResponseSchema.parse({ actorUserId, scope, brief });

    const final = await resolvePilotScope(request, client);
    if (final.kind === "response") return final.response;
    const current = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    const after = await readAccess(client, scope);
    if (final.actorUserId !== actorUserId || !sameScope(current, scope)
      || (Object.keys(access) as (keyof BriefAccess)[]).some((name) => access[name] && !after[name])) {
      return pilotJson("Venue access changed. Open Today again.", 403);
    }
    return Response.json(body, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("Suggestions can't be checked right now.", 503);
  }
}
