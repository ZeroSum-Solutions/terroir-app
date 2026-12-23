import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { createAuthorityAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { noteFailure } from "@/lib/observability/note-failure";

export async function GET(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient(); const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const { businessId, venueId } = resolution.context; const authority = createAuthorityAdapter(client);
    const decide = (required: ("can_receive" | "can_correct")[]) => authority.decide({ actorId: resolution.actorId, businessId, venueId, required });
    const [rows, receive, correct, replace] = await Promise.all([readReceiptHistory(client, { businessId, venueId }), decide(["can_receive"]), decide(["can_correct"]), decide(["can_receive", "can_correct"])]);
    return Response.json({ scope: { actorUserId: resolution.actorUserId, businessId, venueId },
      permissions: { canReceive: receive.allowed, canCorrect: correct.allowed, canReplace: replace.allowed }, rows }, { headers: NO_STORE });
  } catch (error) { noteFailure(error); return pilotJson("Receipt history is temporarily unavailable.", 503); }
}
