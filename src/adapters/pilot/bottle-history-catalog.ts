import { z } from "zod";
import { custodyId, custodyScopeSchema, wholeMl, type CustodyScope } from "@/domains/custody/contract";
import { compareBottleIds, historicalBottleSummarySchema, parseHistoricalBottlePage } from "@/domains/custody/bottle-history-catalog";
import { stockIdentitySchema } from "@/domains/custody/stock-read";
import type { ReceivingDb } from "./receiving-catalog";

// Default LEFT embeds are deliberate: missing/RLS-hidden lineage must refuse the
// page, not silently omit a matching historical bottle. Inactive locations need
// no join: their canonical identity remains usable by the existing history RPC.
const columns = "id,owner_tenant_id,venue_id,lot_id,wine_id,custody_location_id,captured_capacity_ml,status,retired,"
  + "lot:stock_lots(id,owner_tenant_id,package_id,package_volume_ml,origin_disposition_id,"
  + "disposition:receipt_line_dispositions(id,owner_tenant_id,receipt_line_id,"
  + "line:receipt_lines(id,owner_tenant_id,venue_id,received_package_id,package_volume_ml,identity_snapshot,receipt_id,"
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey(id,owner_tenant_id,venue_id))))";
const snapshotSchema = z.object({
  wine_id: custodyId, package_id: custodyId, producer_name: z.string(), wine_name: z.string(),
  vintage_kind: z.enum(["unknown", "non_vintage", "year"]), vintage_year: z.number().int().nullable(), volume_ml: wholeMl.min(1),
});
const rowSchema = z.object({
  id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, lot_id: custodyId, wine_id: custodyId,
  custody_location_id: custodyId, captured_capacity_ml: wholeMl.min(1), status: z.enum(["sealed", "open", "closed"]), retired: z.boolean(),
  lot: z.object({ id: custodyId, owner_tenant_id: custodyId, package_id: custodyId, package_volume_ml: wholeMl.min(1), origin_disposition_id: custodyId,
    disposition: z.object({ id: custodyId, owner_tenant_id: custodyId, receipt_line_id: custodyId,
      line: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId, received_package_id: custodyId,
        package_volume_ml: wholeMl.min(1), identity_snapshot: snapshotSchema, receipt_id: custodyId,
        receipt: z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId }) }) }) }),
});
export function projectHistoricalBottle(value: unknown, scope: CustodyScope) {
  const row = rowSchema.parse(value), lot = row.lot, disposition = lot.disposition, line = disposition.line;
  const snapshot = line.identity_snapshot;
  if ([row.owner_tenant_id, lot.owner_tenant_id, disposition.owner_tenant_id, line.owner_tenant_id, line.receipt.owner_tenant_id]
    .some(id => id !== scope.tenantId) || [row.venue_id, line.venue_id, line.receipt.venue_id].some(id => id !== scope.venueId)
    || row.lot_id !== lot.id || lot.origin_disposition_id !== disposition.id || disposition.receipt_line_id !== line.id
    || line.receipt_id !== line.receipt.id || lot.package_id !== line.received_package_id || lot.package_id !== snapshot.package_id
    || row.wine_id !== snapshot.wine_id || [lot.package_volume_ml, line.package_volume_ml, snapshot.volume_ml].some(ml => ml !== row.captured_capacity_ml)) {
    throw new Error("history_catalog_lineage_mismatch");
  }
  const identity = stockIdentitySchema.parse({ wineId: snapshot.wine_id, packageId: snapshot.package_id,
    producerName: snapshot.producer_name, wineName: snapshot.wine_name, vintageKind: snapshot.vintage_kind,
    vintageYear: snapshot.vintage_year, volumeMl: snapshot.volume_ml });
  return historicalBottleSummarySchema.parse({ bottleId: row.id, lotId: row.lot_id, custodyLocationId: row.custody_location_id,
    status: row.status, retired: row.retired, identity });
}
/** One explicit keyset page; every row, including the continuation sentinel, is checked. */
export async function readHistoricalBottles(client: ReceivingDb, actorUserId: string, rawScope: CustodyScope,
  rawAfter: string | null = null, now: () => Date = () => new Date()) {
  const scope = custodyScopeSchema.parse(rawScope), after = custodyId.nullable().parse(rawAfter), startedAt = now().toISOString();
  let query = client.from("physical_bottles").select(columns, { count: "exact" }).eq("owner_tenant_id", scope.tenantId)
    .eq("venue_id", scope.venueId).order("id", { ascending: true }).range(0, 50);
  if (after !== null) query = query.gt("id", after);
  const { data, error, count } = await query;
  // Exact filtered count also detects a server row cap smaller than our sentinel
  // request. Such a cap must never turn a partial page into false end-of-history.
  if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count === null || count < 0
    || data.length !== Math.min(count, 51)) throw new Error("history_catalog_unavailable");
  const rows = data.map(value => projectHistoricalBottle(value, scope));
  for (let index = 0; index < rows.length; index++) {
    const previous = index === 0 ? after : rows[index - 1].bottleId;
    if (previous !== null && compareBottleIds(previous, rows[index].bottleId) >= 0) throw new Error("history_catalog_cursor_invalid");
  }
  const bottles = rows.slice(0, 50);
  return parseHistoricalBottlePage({ version: 1, actorUserId, scope, after, bottles,
    nextAfter: rows.length === 51 ? bottles[49].bottleId : null,
    observation: { startedAt, completedAt: now().toISOString(), consistency: "multiquery" } });
}
