import { createClient } from "@/lib/supabase/server";
import { NO_STORE, resolvePilotScope, pilotJson } from "@/lib/pilot/scope-context";
import { canReceiveCost } from "@/adapters/pilot/receiving-cost";
import { noteFailure } from "@/lib/observability/note-failure";

export async function GET(request: Request): Promise<Response> {
  try {
    const client = await createClient();
    const first = await resolvePilotScope(request, client);
    if (first.kind === "response") return first.response;
    const scope = { actorUserId: first.actorUserId, businessId: first.context.businessId, venueId: first.context.venueId };
    const allowed = await canReceiveCost(client, scope, first.actorId);
    const final = await resolvePilotScope(request, client);
    if (final.kind === "response") return final.response;
    if (final.actorUserId !== first.actorUserId || final.actorId !== first.actorId
      || final.context.businessId !== scope.businessId || final.context.venueId !== scope.venueId) return pilotJson("Pilot access is not assigned.", 403);
    return Response.json({ scope, canEnterAndViewCost: allowed && await canReceiveCost(client, scope, final.actorId) }, { headers: NO_STORE });
  } catch (error) { noteFailure(error); return pilotJson("Pilot data is temporarily unavailable.", 503); }
}
