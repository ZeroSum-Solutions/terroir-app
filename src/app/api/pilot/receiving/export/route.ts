import { createClient } from "@/lib/supabase/server";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { readReceiptHistory } from "@/adapters/pilot/receiving-history";
import { receiptHistoryCsv } from "@/domains/pilot/receiving/history";
import { noteFailure } from "@/lib/observability/note-failure";
export async function GET(request: Request): Promise<Response> {
  try {
    const client: ReceivingDb = await createClient(); const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const rows = await readReceiptHistory(client, resolution.context);
    return new Response(receiptHistoryCsv(rows), { headers: { ...NO_STORE, "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="terroir-receipt-history.csv"', "X-Content-Type-Options": "nosniff" } });
  } catch (error) { noteFailure(error); return pilotJson("Receipt history export is temporarily unavailable.", 503); }
}
