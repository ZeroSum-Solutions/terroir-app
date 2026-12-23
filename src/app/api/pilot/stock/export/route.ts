import { readInventoryExport } from "@/adapters/pilot/inventory-export";
import { NO_STORE, pilotJson } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

export async function GET(request: Request) {
  try {
    const result = await readInventoryExport(request);
    if (result.kind === "response") return result.response;
    return new Response(result.csv, { headers: { ...NO_STORE, "Cache-Control": "private, no-store", "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${result.filename}"`, "X-Content-Type-Options": "nosniff",
      "X-Terroir-Export-Actor": result.actorUserId, "X-Terroir-Export-Ledger-Actor": result.scope.actorId,
      "X-Terroir-Export-Tenant": result.scope.tenantId, "X-Terroir-Export-Venue": result.scope.venueId,
      "X-Terroir-Export-Started": result.observation.startedAt, "X-Terroir-Export-Completed": result.observation.completedAt,
      "X-Terroir-Export-Consistency": result.observation.consistency, "X-Terroir-Export-Rows": String(result.rowCount) } });
  } catch (error) { noteFailure(error); return pilotJson("The fresh inventory export is unavailable. No file was created.", 503); }
}
