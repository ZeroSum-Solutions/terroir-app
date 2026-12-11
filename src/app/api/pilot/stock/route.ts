import { physicalContext } from "@/adapters/pilot/physical-api";
import { readPhysicalStock } from "@/adapters/pilot/physical-stock";
import { sameScope } from "@/domains/custody/contract";
import { stockWorkspaceSchema } from "@/domains/custody/stock-read";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

export async function GET(request: Request) {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const stock = await readPhysicalStock(context.client, context.scope);
    const body = stockWorkspaceSchema.parse({ ...stock, scope: context.scope, actorUserId: context.actorUserId,
      context: { businessName: context.context.businessName, venueName: context.context.venueName } });
    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final.response;
    const currentScope = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    if (final.actorUserId !== context.actorUserId || !sameScope(currentScope, context.scope)) {
      return pilotJson("Venue access changed. Request stock again.", 403);
    }
    return Response.json(body, { headers: NO_STORE });
  } catch { return pilotJson("Stock is temporarily unavailable.", 503); }
}
