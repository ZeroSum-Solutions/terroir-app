import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { createAuthorityAdapter, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { maySeeReceiptCosts, readReceiptCosts } from "@/adapters/pilot/receipt-costs";
import { readReceiptPage } from "@/adapters/pilot/receiving-history";
import { parseHistoryRequest } from "@/domains/pilot/receiving/history-page";
import { noteFailure } from "@/lib/observability/note-failure";

/** One page of past receipts, newest first, with what this person may do here. */
export async function GET(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient(); const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const { businessId, venueId } = resolution.context, scope = { businessId, venueId }; const authority = createAuthorityAdapter(client);
    const wanted = parseHistoryRequest(new URL(request.url).searchParams, scope);
    if ("refused" in wanted) return pilotJson(wanted.refused, 400);
    const decide = (required: ("can_receive" | "can_correct")[]) => authority.decide({ actorId: resolution.actorId, businessId, venueId, required });
    const [page, receive, correct, replace, seeCosts] = await Promise.all([readReceiptPage(client, scope, wanted),
      decide(["can_receive"]), decide(["can_correct"]), decide(["can_receive", "can_correct"]), maySeeReceiptCosts(client, scope)]);
    // Without the right there is no costs key at all. With it, a failed cost read must not take corrections away: it is null.
    const costs = seeCosts ? { costs: await readReceiptCosts(client, scope, page.rows).catch((error: unknown) => { noteFailure(error); return null; }) } : {};
    return Response.json({ scope: { actorUserId: resolution.actorUserId, businessId, venueId },
      permissions: { canReceive: receive.allowed, canCorrect: correct.allowed, canReplace: replace.allowed }, ...page, ...costs }, { headers: NO_STORE });
  } catch (error) { noteFailure(error); return pilotJson("Receipt history is temporarily unavailable.", 503); }
}
