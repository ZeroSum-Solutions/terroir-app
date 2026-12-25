import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import { createAuthorityAdapter, ReceivingAdapterError, type ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { maySeeReceiptCosts, readReceiptCosts } from "@/adapters/pilot/receipt-costs";
import { readReceiptCorrections } from "@/adapters/pilot/receipt-corrections";
import { readReceiptPage, SEARCH_TOO_LONG } from "@/adapters/pilot/receiving-history";
import { HISTORY_SEARCH_TOO_LONG, parseHistoryRequest } from "@/domains/pilot/receiving/history-page";
import { receiptsWithCorrections } from "@/domains/pilot/receiving/receipt-corrections";
import { safeErrorCode, safeErrorName } from "@/lib/observability/failure-report";
import { noteFailure } from "@/lib/observability/note-failure";

/** The page still goes out without them, so the failure record, kept for 5xx answers only, would never show this. No message: it may carry identifiers. */
const unread = (what: "cost" | "correction") => (error: unknown): null => {
  noteFailure(error);
  console.error(`[pilot/receiving/history] ${what} read failed`, { name: safeErrorName(error), code: safeErrorCode(error) });
  return null;
};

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
    // Someone who lost access on the way sees no rows, which must not read as "never received".
    if (!page.rows.length) {
      const final = await resolvePilotScope(request, client);
      if (final.kind === "response") return final.response;
      if (final.actorId !== resolution.actorId || final.context.businessId !== businessId || final.context.venueId !== venueId) return pilotJson("Pilot access is not assigned.", 403);
    }
    // Without the right there is no costs key at all. With it, a failed cost read must not take corrections away: it is null.
    const costs = seeCosts ? { costs: await readReceiptCosts(client, scope, page.rows).catch(unread("cost")) } : {};
    const corrections = receiptsWithCorrections(page.rows).length ? { corrections: await readReceiptCorrections(client, scope, page.rows).catch(unread("correction")) } : {};
    return Response.json({ scope: { actorUserId: resolution.actorUserId, businessId, venueId },
      permissions: { canReceive: receive.allowed, canCorrect: correct.allowed, canReplace: replace.allowed }, ...page, ...costs, ...corrections }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof ReceivingAdapterError && error.message === SEARCH_TOO_LONG) return pilotJson(HISTORY_SEARCH_TOO_LONG, 400);
    noteFailure(error); return pilotJson("Receipt history is temporarily unavailable.", 503);
  }
}
