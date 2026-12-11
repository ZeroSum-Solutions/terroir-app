import { z } from "zod";
import { receivingId } from "@/domains/pilot/receiving/review-draft";
import { historyRowSchema, type ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { ReceivingAdapterError, type ReceivingDb } from "./receiving-catalog";
import type { PilotScope } from "@/domains/pilot/receiving";

const columns = "receipt_id,owner_tenant_id,venue_id,source_ref,received_at,corrects_receipt_id,package_id,package_count,package_volume_ml,identity_snapshot,reversed,reversed_at,correction_event_id";
const rowSchema = z.object({ receipt_id: receivingId, owner_tenant_id: receivingId, venue_id: receivingId,
  source_ref: z.string(), received_at: z.string(), corrects_receipt_id: receivingId.nullable(), package_id: receivingId,
  package_count: z.number().int(), package_volume_ml: z.number().int(), identity_snapshot: z.object({
    producer_name: z.string(), wine_name: z.string(), vintage_kind: z.enum(["year", "non_vintage", "unknown"]), vintage_year: z.number().int().nullable() }),
  reversed: z.boolean(), reversed_at: z.string().nullable(), correction_event_id: receivingId.nullable() });
export async function readReceiptHistory(client: ReceivingDb, scope: PilotScope): Promise<ReceiptHistoryRow[]> {
  const rows: ReceiptHistoryRow[] = []; const seen = new Set<string>();
  // A short page is not an end marker (a hosted row cap below 1000 would truncate silently): advance by rows received and stop only on an empty page.
  for (let start = 0; ;) {
    if (rows.length > 5000) throw new ReceivingAdapterError("receipt_history_limit");
    const { data, error } = await client.from("pilot_receipt_history").select(columns)
      .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId)
      .order("receipt_id").order("package_id").range(start, start + 999);
    if (error) throw new ReceivingAdapterError("receipt_history_unavailable");
    const page = z.array(rowSchema).parse(data ?? []);
    for (const row of page) {
      const key = `${row.receipt_id}:${row.package_id}`;
      if (row.owner_tenant_id !== scope.businessId || row.venue_id !== scope.venueId || seen.has(key)) throw new ReceivingAdapterError("receipt_history_scope_or_duplicate");
      seen.add(key); rows.push(historyRowSchema.parse({ receiptId: row.receipt_id, businessId: row.owner_tenant_id, venueId: row.venue_id,
        sourceRef: row.source_ref, receivedAt: row.received_at, correctsReceiptId: row.corrects_receipt_id, packageId: row.package_id,
        packageCount: row.package_count, packageVolumeMl: row.package_volume_ml, producerName: row.identity_snapshot.producer_name,
        wineName: row.identity_snapshot.wine_name, vintageKind: row.identity_snapshot.vintage_kind, vintageYear: row.identity_snapshot.vintage_year,
        reversed: row.reversed, reversedAt: row.reversed_at, correctionEventId: row.correction_event_id }));
    }
    if (page.length === 0) return rows;
    start += page.length;
  }
}
