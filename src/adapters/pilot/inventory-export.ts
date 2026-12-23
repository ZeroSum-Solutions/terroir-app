import { z } from "zod";
import { physicalContext } from "./physical-api";
import { readPhysicalStock } from "./physical-stock";
import type { ReceivingDb } from "./receiving-catalog";
import { custodyId, sameScope, type CustodyScope } from "@/domains/custody/contract";
import { createInventoryCsv, exportPlaceSchema, type ExportPlace } from "@/domains/custody/inventory-export";
import { EXPORT_TOO_LARGE_MESSAGE, StockTooLargeError } from "@/domains/custody/stock-read";
import { NO_STORE, pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

const placeRow = z.object({ id: custodyId, tenant_id: custodyId, venue_id: custodyId, parent_location_id: custodyId.nullable(),
  kind: z.enum(["venue", "room", "bin"]), name: z.string(), active: z.literal(true) });
/** Existing authenticated/RLS select only. Full cursor completion is required. */
export async function readInventoryPlaces(client: ReceivingDb, scope: CustodyScope): Promise<ExportPlace[]> {
  const places: ExportPlace[] = []; let cursor: string | null = null;
  for (;;) {
    let query = client.from("custody_locations").select("id,tenant_id,venue_id,parent_location_id,kind,name,active")
      .eq("tenant_id", scope.tenantId).eq("venue_id", scope.venueId).eq("active", true).order("id").range(0, 999);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error || !Array.isArray(data) || data.length > 1000 || places.length + data.length > 10000) throw new Error("inventory_places_unavailable");
    let previous: string | null = cursor;
    for (const value of data) {
      const row = placeRow.parse(value);
      if (row.tenant_id !== scope.tenantId || row.venue_id !== scope.venueId || previous !== null && row.id <= previous) throw new Error("inventory_places_cursor_invalid");
      places.push(exportPlaceSchema.parse({ id: row.id, tenantId: row.tenant_id, venueId: row.venue_id, parentId: row.parent_location_id, kind: row.kind, name: row.name })); previous = row.id;
    }
    // A short page is not an end marker: a hosted row cap below 1000 would silently truncate places.
    if (data.length === 0) return places;
    cursor = previous;
  }
}
/** Fresh authority before reads and again before egress; no service client or stock writer. */
export async function readInventoryExport(request: Request, now: () => Date = () => new Date()) {
  const context = await physicalContext(request);
  if (context.kind === "response") return context;
  const expectedActor = request.headers.get("X-Terroir-Actor-User");
  if (expectedActor !== null && (!custodyId.safeParse(expectedActor).success || expectedActor !== context.actorUserId)) return { kind: "response", response: pilotJson("Sign in to the original venue before exporting.", 403) } as const;
  const startedAt = now().toISOString();
  /** Null while the same person still has the same venue. */
  const lostAccess = async () => {
    const final = await resolvePilotScope(request, context.client);
    if (final.kind === "response") return final;
    const currentScope = { actorId: final.actorId, tenantId: final.context.businessId, venueId: final.context.venueId };
    return final.actorUserId === context.actorUserId && sameScope(currentScope, context.scope) ? null
      : { kind: "response", response: pilotJson("Venue access changed. Request a new export.", 403) } as const;
  };
  let stock;
  try { stock = await readPhysicalStock(context.client, context.scope, now); } catch (error) {
    if (!(error instanceof StockTooLargeError)) throw error;
    return await lostAccess() ?? { kind: "response", response: Response.json({ code: "stock_too_large", message: EXPORT_TOO_LARGE_MESSAGE }, { status: 413, headers: NO_STORE }) } as const;
  }
  const places = await readInventoryPlaces(context.client, context.scope);
  const observation = { startedAt, completedAt: now().toISOString(), consistency: "multiquery" as const };
  const output = createInventoryCsv({ ...stock, observation, scope: context.scope, actorUserId: context.actorUserId,
    context: { businessName: context.context.businessName, venueName: context.context.venueName } }, places);
  const denied = await lostAccess();
  if (denied) return denied;
  return { kind: "export", ...output, actorUserId: context.actorUserId, scope: context.scope } as const;
}
