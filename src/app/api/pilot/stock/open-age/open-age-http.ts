import { readOpenBottleOpenings } from "@/adapters/pilot/open-bottle-age";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { sameScope } from "@/domains/custody/contract";
import { openBottleAges, openBottleAgesSchema } from "@/domains/custody/open-bottle-age";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

/**
 * GET /api/pilot/stock/open-age: when each open bottle at one venue was opened. Read-only, and
 * open to the same people as the stock list. Venue access is checked again after the read.
 */
export async function openAgeRoute(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const openings = await readOpenBottleOpenings(context.client, context.scope);
    const body = openBottleAgesSchema.parse({
      actorUserId: context.actorUserId, scope: context.scope, ...openBottleAges(openings, new Date()),
    });
    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final.response;
    const current = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== context.actorUserId || !sameScope(current, context.scope)) {
      return pilotJson("Venue access changed. Request open bottles again.", 403);
    }
    return Response.json(body, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("How long bottles have been open can't be read right now.", 503);
  }
}
