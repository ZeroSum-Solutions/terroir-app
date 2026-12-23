import { readCountDeliveries } from "@/adapters/pilot/count-deliveries";
import { physicalContext } from "@/adapters/pilot/physical-api";
import { sameScope } from "@/domains/custody/contract";
import { noteFailure } from "@/lib/observability/note-failure";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

/** Which deliveries of one venue were taken back or counted to zero. Read-only, for Count. Venue access is checked again after the read. */
export async function GET(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const deliveries = await readCountDeliveries(context.client, context.scope);
    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final.response;
    const current = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== context.actorUserId || !sameScope(current, context.scope)) {
      return pilotJson("Venue access changed. Request these deliveries again.", 403);
    }
    return Response.json({ actorUserId: context.actorUserId, scope: context.scope, ...deliveries }, { headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return pilotJson("Reversed deliveries can't be read right now.", 503);
  }
}
