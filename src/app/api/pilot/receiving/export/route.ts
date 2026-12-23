import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { receiptLinePages } from "@/adapters/pilot/receiving-history";
import { RECEIPT_HISTORY_CSV_HEADER, receiptHistoryCsvLines } from "@/domains/pilot/receiving/history";
import { noteFailure } from "@/lib/observability/note-failure";

/**
 * Every past receipt as CSV. The whole history is read before the first byte is
 * sent, so a read that fails halfway is a plain refusal and never a file that
 * looks complete. It is then sent in pieces, which has no size limit.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient(); const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const { businessId, venueId } = resolution.context;
    const encoder = new TextEncoder(), pieces = [encoder.encode(RECEIPT_HISTORY_CSV_HEADER)];
    for await (const rows of receiptLinePages(client, { businessId, venueId })) pieces.push(encoder.encode(receiptHistoryCsvLines(rows)));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull(controller) { if (sent < pieces.length) controller.enqueue(pieces[sent++]); else controller.close(); } });
    return new Response(body, { headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="terroir-receipt-history.csv"', "X-Content-Type-Options": "nosniff" } });
  } catch (error) { noteFailure(error); return pilotJson("Receipt history export is temporarily unavailable.", 503); }
}
