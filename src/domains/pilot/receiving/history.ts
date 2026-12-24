import { z } from "zod";
import { receivingId, receiptSubmissionSchema } from "./review-draft";
import { escapeCsvField } from "./export";
import type { ReceiptCorrections } from "./receipt-corrections";
import { isLedgerText } from "./text-rules";

export const historyRowSchema = z.strictObject({ receiptId: receivingId, businessId: receivingId, venueId: receivingId,
  sourceRef: z.string().max(400), receivedAt: z.string().datetime({ offset: true }), correctsReceiptId: receivingId.nullable(),
  packageId: receivingId, packageCount: z.number().int().min(1).max(2147483647), packageVolumeMl: z.number().int().min(50).max(30000),
  producerName: z.string().max(1000), wineName: z.string().max(1000), vintageKind: z.enum(["year", "non_vintage", "unknown"]), vintageYear: z.number().int().nullable(),
  reversed: z.boolean(), reversedAt: z.string().datetime({ offset: true }).nullable(), correctionEventId: receivingId.nullable() });
export type ReceiptHistoryRow = z.infer<typeof historyRowSchema>;
const base = { operationKey: receivingId, expectedActorUserId: receivingId, receiptId: receivingId,
  reason: z.string().refine((value) => isLedgerText(value, 1000)), sourceRef: z.string().refine((value) => isLedgerText(value, 400)) };
export const correctionSubmissionSchema = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("reverse"), ...base }),
  z.strictObject({ mode: z.literal("replace"), ...base, replacement: receiptSubmissionSchema.omit({ operationKey: true, expectedActorUserId: true, sourceRef: true }) }),
]);
export type CorrectionSubmission = z.infer<typeof correctionSubmissionSchema>;
export const operationResultViewSchema = z.strictObject({ version: z.literal(1), operationId: receivingId, operationKey: receivingId,
  kind: z.enum(["receive", "reverse", "replace"]), receiptId: receivingId.nullable(), reversedReceiptId: receivingId.nullable(),
  eventIds: z.array(receivingId).min(1).max(2), committedAt: z.string().datetime({ offset: true }) });
export function matchingCorrection(submission: CorrectionSubmission, result: unknown): boolean {
  const parsed = operationResultViewSchema.safeParse(result); if (!parsed.success) return false; const value = parsed.data;
  return value.operationKey === submission.operationKey && value.kind === submission.mode && value.reversedReceiptId === submission.receiptId
    && new Set(value.eventIds).size === value.eventIds.length
    && (submission.mode === "reverse" ? value.receiptId === null && value.eventIds.length === 1 : value.receiptId !== null && value.receiptId !== submission.receiptId && value.eventIds.length === 2);
}
export const RECEIPT_HISTORY_CSV_HEADER = ["receipt_id", "source_ref", "received_at", "corrects_receipt_id", "package_id", "package_count",
  "package_volume_ml", "producer", "wine", "vintage", "reversed", "reversed_at", "correction_event_id",
  "correction_reason", "corrected_by", "counted_before_correction", "count_kept", "count_carried_over"].join(",") + "\r\n";
/** The lines for some receipts, without the header, so a long history can be sent a page at a time. */
export function receiptHistoryCsvLines(rows: readonly ReceiptHistoryRow[], { corrections, carried }: ReceiptCorrections): string {
  const corrected = new Map(corrections.map((item) => [item.receiptId, item])), kept = new Map(carried.map((item) => [item.receiptId, item.countedPackages]));
  return rows.map((row) => { const note = corrected.get(row.receiptId); return [row.receiptId, row.sourceRef, row.receivedAt, row.correctsReceiptId ?? "", row.packageId,
    String(row.packageCount), String(row.packageVolumeMl), row.producerName, row.wineName,
    row.vintageKind === "year" ? String(row.vintageYear) : row.vintageKind, String(row.reversed), row.reversedAt ?? "", row.correctionEventId ?? "",
    note?.reason ?? "", note ? note.email ?? note.role : "", String(note?.countedPackages ?? ""), note && note.countedPackages !== null ? String(note.countKept) : "",
    String(kept.get(row.receiptId) ?? "")]
    .map((value) => escapeCsvField(value, true)).join(",") + "\r\n"; }).join("");
}
export function receiptHistoryCsv(rows: readonly ReceiptHistoryRow[], corrections: ReceiptCorrections = { corrections: [], carried: [] }): string {
  return RECEIPT_HISTORY_CSV_HEADER + receiptHistoryCsvLines(rows, corrections);
}
