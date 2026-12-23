import { z } from "zod";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";
import type { ReceivingDb } from "./receiving-catalog";

/** Ids named in one request. A longer list would make a long request line. */
const IDS_PER_READ = 50;
/** Stock waits for these dates, and a screen gives up on stock after 15 seconds. Only the order of deliveries rests on them. */
const DATES_LIMIT_MS = 3_000;
const receiptSchema = z.object({ id: custodyId, owner_tenant_id: custodyId, venue_id: custodyId,
  received_at: z.string().optional(), corrects_receipt_id: custodyId.nullish() });
export type StockReceipt = z.infer<typeof receiptSchema>;

async function readReceipts(client: ReceivingDb, scope: CustodyScope, ids: readonly string[], stopped: () => boolean): Promise<StockReceipt[]> {
  const rows: StockReceipt[] = [];
  for (let from = 0; from < ids.length && !stopped(); from += IDS_PER_READ) {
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
 * Nothing extra is read unless some receipt is a correction. A lookup that fails or takes too long costs only the
 * dates it would have found, never the stock; a receipt of another venue is still refused.
 */
export async function readDeliveryDates(client: ReceivingDb, scope: CustodyScope, receipts: readonly StockReceipt[]): Promise<Map<string, string | undefined>> {
  const known = new Map(receipts.map(receipt => [receipt.id, receipt])), asked = new Set(known.keys());
  let over = false, timer: ReturnType<typeof setTimeout> | undefined;
  const lookUp = async () => {
    for (let wanted = receipts; !over;) {
      const missing = [...new Set(wanted.flatMap(receipt => receipt.corrects_receipt_id ?? []))].filter(id => !asked.has(id));
      if (missing.length === 0) return;
      for (const id of missing) asked.add(id);
      wanted = await readReceipts(client, scope, missing, () => over);
      for (const receipt of wanted) known.set(receipt.id, receipt);
    }
  };
  const timeUp = new Promise<never>((_, reject) => { timer = setTimeout(() => { over = true; reject(new Error("delivery_dates_too_slow")); }, DATES_LIMIT_MS); });
  try { await Promise.race([lookUp(), timeUp]); }
  catch (error) {
    if (error instanceof Error && error.message === "stock_scope_mismatch") throw error;
    console.error("[pilot/stock] some delivery dates could not be read; their order stays unknown");
  } finally { clearTimeout(timer); }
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
