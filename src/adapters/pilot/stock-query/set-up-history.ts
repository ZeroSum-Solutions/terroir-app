import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyId, type CustodyScope } from "@/domains/custody/contract";

const CHUNK = 100;
const lotRows = z.array(z.looseObject({ lot_id: custodyId }));
const receiptRows = z.array(z.looseObject({ receipt_id: custodyId }));
type Candidate = { lot_id: string; lot: { disposition: { line: { receipt_id: string } } } };

/**
 * Lots at zero packages whose bottles were set up once and have all been counted away. The live read shows no
 * bottle for them, so without this they look as if they were never set up and Count turns them away.
 * Evidence is the lot's first physical bottle, kept after it retires, minus deliveries that were taken back.
 * Only zero balances are asked about, so a venue with none costs no extra read.
 */
export async function readSetUpHistory(client: ReceivingDb, scope: CustodyScope, candidates: readonly Candidate[]): Promise<Set<string>> {
  const lots = [...new Set(candidates.map(row => row.lot_id))];
  const found = new Set<string>();
  for (let from = 0; from < lots.length; from += CHUNK) {
    const { data, error } = await client.from("physical_bottles").select("lot_id").eq("owner_tenant_id", scope.tenantId)
      .eq("venue_id", scope.venueId).eq("lot_ordinal", 1).in("lot_id", lots.slice(from, from + CHUNK));
    if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
    for (const row of lotRows.parse(data)) found.add(row.lot_id);
  }
  const receipts = [...new Set(candidates.filter(row => found.has(row.lot_id)).map(row => row.lot.disposition.line.receipt_id))];
  const reversed = new Set<string>();
  for (let from = 0; from < receipts.length; from += CHUNK) {
    const chunk = receipts.slice(from, from + CHUNK);
    // One row per delivery line, so the hosted row cap can cut a page short. Only the id matters: ask again past the last one until nothing is left.
    for (let after = ""; ;) {
      let query = client.from("pilot_receipt_history").select("receipt_id").eq("owner_tenant_id", scope.tenantId)
        .eq("venue_id", scope.venueId).eq("reversed", true).in("receipt_id", chunk).order("receipt_id").range(0, 999);
      if (after) query = query.gt("receipt_id", after);
      const { data, error } = await query;
      if (error || !Array.isArray(data)) throw new Error("stock_read_unavailable");
      if (data.length === 0) break;
      const ids = receiptRows.parse(data).map(row => row.receipt_id);
      for (const receiptId of ids) reversed.add(receiptId);
      const next = ids.reduce((last, receiptId) => receiptId > last ? receiptId : last);
      if (next <= after) throw new Error("stock_cursor_invalid");
      after = next;
    }
  }
  return new Set(candidates.filter(row => found.has(row.lot_id) && !reversed.has(row.lot.disposition.line.receipt_id)).map(row => row.lot_id));
}
