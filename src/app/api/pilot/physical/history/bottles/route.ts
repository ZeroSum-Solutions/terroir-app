import { physicalContext } from "@/adapters/pilot/physical-api";
import { readHistoricalBottles } from "@/adapters/pilot/bottle-history-catalog";
import { custodyId, sameScope } from "@/domains/custody/contract";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

export async function GET(request: Request): Promise<Response> {
  try {
    const context = await physicalContext(request);
    if (context.kind === "response") return context.response;
    const values = new URL(request.url).searchParams.getAll("after");
    const parsed = custodyId.nullable().safeParse(values.length === 0 ? null : values[0]);
    if (values.length > 1 || !parsed.success) return pilotJson("Choose a valid bottle history page.", 400);
    const page = await readHistoricalBottles(context.client, context.actorUserId, context.scope, parsed.data);
    const fresh = await physicalContext(request);
    if (fresh.kind === "response") return fresh.response;
    if (fresh.actorUserId !== context.actorUserId || !sameScope(fresh.scope, context.scope)) return pilotJson("Return to the original bottle workspace.", 403);
    return Response.json(page, { headers: NO_STORE });
  } catch (error) { noteFailure(error); return pilotJson("Bottle history is temporarily unavailable.", 503); }
}
