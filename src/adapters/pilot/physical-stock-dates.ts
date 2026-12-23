import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "./receiving-catalog";

/** Ids named in one request. A longer list would make a long request line. */
const IDS_PER_READ = 50;
const receiptSchema = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  received_at: z.string().optional(), corrects_receipt_id: custodyId.nullish() });
export type StockReceipt = z.infer<typeof receiptSchema>;

async function readReceipts(client: ReceivingDb, scope: CustodyScope, ids: readonly string[]): Promise<StockReceipt[]> {
  const rows: StockReceipt[] = [];
  for (let from = 0; from < ids.length; from += IDS_PER_READ) {
    const { data, error } = await client.from("receipts").select("id,owner_tenant_id,venue_id,received_at,corrects_receipt_id")
      .eq("owner_tenant_id", scope.tenantId).eq("venue_id", scope.venueId).in("id", ids.slice(from, from + IDS_PER_READ)).order("id");
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    for (const value of data) {
      const row = receiptSchema.parse(value);
      if (row.owner_tenant_id !== scope.tenantId || row.venue_id !== scope.venueId) throw new Error("stock_scope_mismatch");
      rows.push(row);
    }
  }
  return rows;
}

/**
 * When each receipt's delivery arrived. A corrected receipt is recorded anew at the moment of the correction, so it
 * takes the date of the delivery it corrects, however many corrections back that is. A delivery whose first receipt
 * can't be read has no date: the correction's own date would put an old delivery behind newer ones.
 * Nothing extra is read unless some receipt is a correction.
 */
export async function readDeliveryDates(client: ReceivingDb, scope: CustodyScope, receipts: readonly StockReceipt[]): Promise<Map<string, string | undefined>> {
  const known = new Map(receipts.map(receipt => [receipt.id, receipt])), asked = new Set(known.keys());
  for (let wanted = receipts; ;) {
    const missing = [...new Set(wanted.flatMap(receipt => receipt.corrects_receipt_id ?? []))].filter(id => !asked.has(id));
    if (missing.length === 0) break;
    for (const id of missing) asked.add(id);
    wanted = await readReceipts(client, scope, missing);
    for (const receipt of wanted) known.set(receipt.id, receipt);
  }
  return new Map(receipts.map(receipt => {
    const visited = new Set([receipt.id]);
    let origin: StockReceipt | undefined = receipt;
    while (origin?.corrects_receipt_id) {
      const parent: StockReceipt | undefined = visited.has(origin.corrects_receipt_id) ? undefined : known.get(origin.corrects_receipt_id);
      if (parent) visited.add(parent.id);
      origin = parent;
    }
    return [receipt.id, origin?.received_at];
  }));
}
