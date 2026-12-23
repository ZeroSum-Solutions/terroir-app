import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { StockLot } from "@/domains/custody/stock-read";
import type { ReceivingDb } from "./receiving-catalog";

const CHUNK = 100;
const COLUMNS = "id,bottles:physical_bottles!physical_bottles_lot_id_owner_tenant_id_fkey!inner(id),"
  + "disposition:receipt_line_dispositions!inner(line:receipt_lines!inner("
  + "receipt:receipts!receipt_lines_receipt_id_owner_tenant_id_venue_id_fkey!inner(venue_id,"
  + "reversals:stock_movements!stock_movements_receipt_id_owner_tenant_id_venue_id_fkey(id))))";
const rowSchema = z.object({ id: custodyId, bottles: z.array(z.unknown()).min(1),
  disposition: z.object({ line: z.object({ receipt: z.object({ venue_id: custodyId, reversals: z.array(z.unknown()) }) }) }) });

/** Of these lots, those that ever had bottles and whose delivery was not taken back out. A count accepts the first (0168); nothing can be counted onto the second. */
async function readCountedToZero(client: ReceivingDb, scope: CustodyScope, ids: readonly string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += CHUNK) {
    const { data, error } = await client.from("stock_lots").select(COLUMNS).eq("owner_tenant_id", scope.tenantId)
      .eq("disposition.line.receipt.venue_id", scope.venueId).eq("disposition.line.receipt.reversals.kind", "reverse")
      .in("id", ids.slice(start, start + CHUNK)).limit(1, { referencedTable: "bottles" });
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    for (const value of data) {
      const row = rowSchema.parse(value), { receipt } = row.disposition.line;
      if (receipt.venue_id !== scope.venueId) throw new Error("stock_scope_mismatch");
      if (receipt.reversals.length === 0) found.add(row.id);
    }
  }
  return found;
}

/** Marks the lots that were set up and then counted to zero. They hold no live bottle, so the stock read alone can't tell them from stock never set up. */
export async function markCountedToZero(client: ReceivingDb, scope: CustodyScope, lots: StockLot[]): Promise<StockLot[]> {
  const empty = (lot: StockLot) => lot.materializedCount === 0 && lot.packageCount === 0;
  const lotIds = [...new Set(lots.filter(empty).map(lot => lot.lotId))];
  if (lotIds.length === 0) return lots;
  const counted = await readCountedToZero(client, scope, lotIds);
  // A delivery has one row per place: only its empty rows are marked, not the place that still holds bottles.
  return lots.map(lot => empty(lot) && counted.has(lot.lotId) ? { ...lot, countedToZero: true as const } : lot);
}
