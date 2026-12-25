import { z } from "zod";
import type { PilotScope } from "@/domains/pilot/receiving";
import { receiptCorrectionsSchema, receiptsWithCorrections, type ReceiptCorrections } from "@/domains/pilot/receiving/receipt-corrections";
import { receivingId } from "@/domains/pilot/receiving/review-draft";
import { ReceivingAdapterError, type ReceivingDb } from "./receiving-catalog";

/** The most receipts the database function takes at once. */
const BATCH = 1000;
const answerSchema = receiptCorrectionsSchema.extend({ version: z.literal(1), businessId: receivingId, venueId: receivingId });
type Row = Parameters<typeof receiptsWithCorrections>[0][number];

/**
 * The corrections behind rows already read, from `pilot_receipt_corrections` on
 * the caller's own client: the database checks their access again. Rows with
 * nothing to look up cost no call. A reversed receipt whose correction does not
 * come back is a failed read, never "no note". So is a receipt read as standing
 * whose correction does come back: it was corrected between the two reads.
 */
export async function readReceiptCorrections(client: ReceivingDb, scope: PilotScope, rows: readonly Row[]): Promise<ReceiptCorrections> {
  const ids = receiptsWithCorrections(rows), found: ReceiptCorrections = { corrections: [], carried: [] };
  for (let start = 0; start < ids.length; start += BATCH) {
    const batch = ids.slice(start, start + BATCH), asked = new Set(batch);
    const { data, error } = await client.rpc("pilot_receipt_corrections", { p_business_id: scope.businessId, p_venue_id: scope.venueId, p_receipt_ids: batch });
    if (error) throw new ReceivingAdapterError("receipt_corrections_unavailable", { cause: error });
    const { businessId, venueId, corrections, carried } = answerSchema.parse(data);
    const known = [corrections, carried].every((list) => new Set(list.map((item) => item.receiptId)).size === list.length && list.every((item) => asked.has(item.receiptId)));
    if (businessId !== scope.businessId || venueId !== scope.venueId || !known) throw new ReceivingAdapterError("receipt_corrections_scope_or_duplicate");
    found.corrections.push(...corrections); found.carried.push(...carried);
  }
  const answered = new Set(found.corrections.map((item) => item.receiptId));
  if (rows.some((row) => row.reversed !== answered.has(row.receiptId))) throw new ReceivingAdapterError("receipt_corrections_incomplete");
  return found;
}
