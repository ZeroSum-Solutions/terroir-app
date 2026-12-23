import { custodyScopeSchema, type CustodyScope } from "@/domains/custody/contract";
import { MAX_INVENTORY_CSV_BYTES } from "@/domains/custody/inventory-export";
import { EXPORT_TOO_LARGE_MESSAGE, stockObservationSchema } from "@/domains/custody/stock-read";
import { scopeQuery } from "./physical-client-api";
/** The stock list can't be made at this size: its message is for the person, and trying again won't help. */
export class InventoryExportTooLargeError extends Error {
  constructor() { super(EXPORT_TOO_LARGE_MESSAGE); this.name = "InventoryExportTooLargeError"; }
}
export async function loadInventoryCsv(actorUserId: string, scope: CustodyScope, signal: AbortSignal) {
  const response = await fetch(`/api/pilot/stock/export${scopeQuery({ businessId: scope.tenantId, venueId: scope.venueId })}`,
    { method: "GET", cache: "no-store", signal, headers: { "X-Terroir-Actor-User": actorUserId } });
  if (response.status === 413) throw new InventoryExportTooLargeError();
  if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? "inventory_export_denied" : "inventory_export_unavailable");
  const headers = response.headers;
  if (headers.get("X-Terroir-Export-Actor") !== actorUserId || headers.get("X-Terroir-Export-Ledger-Actor") !== scope.actorId
    || headers.get("X-Terroir-Export-Tenant") !== scope.tenantId || headers.get("X-Terroir-Export-Venue") !== scope.venueId
    || !headers.get("Content-Type")?.startsWith("text/csv") || !headers.get("Cache-Control")?.includes("no-store")) throw new Error("inventory_export_scope_changed");
  custodyScopeSchema.parse(scope);
  const observation = stockObservationSchema.parse({ startedAt: headers.get("X-Terroir-Export-Started"), completedAt: headers.get("X-Terroir-Export-Completed"), consistency: headers.get("X-Terroir-Export-Consistency") });
  const rows = headers.get("X-Terroir-Export-Rows");
  if (!rows || !/^(0|[1-9][0-9]{0,4})$/.test(rows) || Number(rows) > 20000) throw new Error("inventory_export_invalid");
  const disposition = headers.get("Content-Disposition"), filename = disposition?.match(/^attachment; filename="(terroir-inventory-[a-f0-9-]+-[0-9]{8}T[0-9]{6}Z\.csv)"$/)?.[1];
  if (!filename || !filename.startsWith(`terroir-inventory-${scope.venueId}-`)) throw new Error("inventory_export_invalid");
  const content = await response.blob();
  if (content.size > MAX_INVENTORY_CSV_BYTES || content.size === 0) throw new Error("inventory_export_invalid");
  return { content, filename, rowCount: Number(rows), observation };
}
