import { z } from "zod";
import { receivingId, receivingScopeSchema, reviewedPackageSchema, receiptSubmissionSchema, type ReceivingScope } from "./review-draft";
import { parseReceivingCsvTable, MAX_RECEIVING_CSV_BYTES } from "./reviewed-csv";
import { isLedgerText } from "./text-rules";

export const deliverySubmissionSchema = receiptSubmissionSchema.omit({ cost: true, costRecord: true });
export type DeliverySubmission = z.infer<typeof deliverySubmissionSchema>;
export const dispositionSchema = z.enum(["none", "delivery_difference", "excluded", "damage", "substitution"]);
const countText = z.string().max(10);
export const deliveryRowSchema = z.strictObject({ id: receivingId, sourceRow: z.number().int().min(1).max(101), sourceProduct: z.string().max(200),
  product: z.string().max(200), sourceRef: z.string().max(400), planned: countText, arrived: countText, accepted: countText, excluded: countText,
  disposition: dispositionSchema, note: z.string().max(400), candidate: reviewedPackageSchema.nullable(), operationKey: receivingId.nullable(),
  revision: z.number().int().min(1).max(2147483647), confirmedRevision: z.number().int().positive().nullable(),
  status: z.enum(["review", "prepared", "recorded", "zero", "legacy_pending", "legacy_recorded"]),
  submission: deliverySubmissionSchema.nullable(), receipt: z.strictObject({ receiptId: receivingId, operationKey: receivingId, committedAt: z.string().datetime({ offset: true }) }).nullable(),
  legacyReceiptId: receivingId.nullable(), legacyReview: z.strictObject({ product: z.string().max(200), packageCount: countText, sourceRef: z.string().max(400) }).nullable(),
  /** The private cost this frozen row is being sent with: an opaque id, never a price. Absent on every other row, so older lists keep their exact bytes. */
  costRecordId: receivingId.optional(),
});
export type DeliveryRow = z.infer<typeof deliveryRowSchema>;
export const deliveryDraftSchema = z.strictObject({ version: z.literal(2), scope: receivingScopeSchema, kind: z.enum(["manual", "csv"]),
  sourceText: z.string().max(MAX_RECEIVING_CSV_BYTES).refine(value => new TextEncoder().encode(value).length <= MAX_RECEIVING_CSV_BYTES),
  activeRowId: receivingId.nullable(), rows: z.array(deliveryRowSchema).max(101),
}).superRefine((draft, context) => {
  if (new Set(draft.rows.flatMap(row => row.operationKey ? [row.operationKey] : [])).size !== draft.rows.filter(row => row.operationKey !== null).length || new Set(draft.rows.map(row => row.id)).size !== draft.rows.length || new Set(draft.rows.map(row => row.sourceRow)).size !== draft.rows.length
    || draft.activeRowId !== null && !draft.rows.some(row => row.id === draft.activeRowId)) context.addIssue({ code: "custom", message: "delivery_row_identity_invalid" });
  if (draft.rows.length > 100 && !(draft.rows.some(row => ["legacy_pending", "legacy_recorded"].includes(row.status) && row.submission !== null && row.planned === "" && row.arrived === "" || row.legacyReview !== null))) context.addIssue({ code: "custom", message: "delivery_source_bound_exceeded" });
  for (const row of draft.rows) {
    const pending = row.status === "prepared" || row.status === "legacy_pending", recorded = row.status === "recorded" || row.status === "legacy_recorded" && row.submission !== null;
    if ((pending || recorded) && (!row.submission || !row.candidate || row.operationKey !== row.submission.operationKey
      || row.submission.expectedActorUserId !== draft.scope.actorUserId || row.candidate.packageId !== row.submission.packageId
      || row.candidate.approvalId !== row.submission.approvalId || row.candidate.volumeMl !== row.submission.packageVolumeMl
      || row.accepted !== String(row.submission.packageCount) || row.sourceRef.trim() !== row.submission.sourceRef)) context.addIssue({ code: "custom", message: "delivery_frozen_binding_invalid" });
    if (recorded && (!row.receipt || row.receipt.operationKey !== row.operationKey)
      || row.status === "legacy_recorded" && !row.legacyReceiptId || row.status === "zero" && (row.accepted !== "0" || row.submission !== null)
      || row.costRecordId !== undefined && row.submission === null
      || row.status === "review" && (row.submission !== null || row.receipt !== null)) context.addIssue({ code: "custom", message: "delivery_progress_invalid" });
    if ((row.status === "prepared" || row.status === "recorded" || row.status === "zero") && (row.confirmedRevision !== row.revision || deliveryIssues(row).length)) context.addIssue({ code: "custom", message: "delivery_review_invalid" });
  }
});
export type DeliveryDraft = z.infer<typeof deliveryDraftSchema>;
export type DeliveryPatch = Partial<Pick<DeliveryRow, "product" | "sourceRef" | "planned" | "arrived" | "accepted" | "excluded" | "disposition" | "note" | "candidate" | "operationKey">>;
export function emptyDelivery(scope: ReceivingScope): DeliveryDraft { return { version: 2, scope, kind: "manual", sourceText: "", activeRowId: null, rows: [] }; }
export function wholeCount(text: string): number | null { return /^(0|[1-9][0-9]{0,9})$/.test(text) && Number(text) <= 2147483647 ? Number(text) : null; }
export function deliveryIssues(row: DeliveryRow): string[] {
  const issues: string[] = [], planned = wholeCount(row.planned), arrived = wholeCount(row.arrived), accepted = wholeCount(row.accepted), excluded = wholeCount(row.excluded);
  if ([planned, arrived, accepted, excluded].some(value => value === null)) issues.push("Enter whole numbers for ordered, arrived, accepted and turned away. Use 0 for none.");
  if (arrived !== null && accepted !== null && excluded !== null && accepted + excluded !== arrived) issues.push("What you accept and what you turn away must add up to what arrived.");
  if (!row.product.trim()) issues.push("Enter the wine as the supplier wrote it.");
  if (!row.candidate || !row.operationKey) issues.push("Choose the wine that came.");
  if (!isLedgerText(row.sourceRef.trim(), 400)) issues.push("Enter the invoice or delivery note number.");
  if (excluded !== null && excluded > 0 && row.disposition === "none" || planned !== null && arrived !== null && planned !== arrived && row.disposition === "none") issues.push("Choose what differs.");
  if (row.disposition !== "none" && !isLedgerText(row.note.trim(), 400)) issues.push("Say why it differs.");
  return issues;
}
export function deliveryDeltas(row: DeliveryRow) {
  const planned = wholeCount(row.planned), arrived = wholeCount(row.arrived), accepted = wholeCount(row.accepted);
  return { arrivedMinusPlanned: planned === null || arrived === null ? null : arrived - planned,
    acceptedMinusPlanned: planned === null || accepted === null ? null : accepted - planned };
}
export function deliveryTotals(rows: DeliveryRow[]) {
  const fields = ["planned", "arrived", "accepted", "excluded"] as const;
  return Object.fromEntries(fields.map(field => [field, rows.every(row => wholeCount(row[field]) !== null) ? rows.reduce((total, row) => total + wholeCount(row[field])!, 0) : null])) as Record<typeof fields[number], number | null>;
}
export function newDeliveryRow(id: string, sourceRow: number, product: string, sourceRef: string): DeliveryRow {
  return { id, sourceRow, sourceProduct: product, product, sourceRef, planned: "", arrived: "", accepted: "", excluded: "", disposition: "none", note: "", candidate: null, operationKey: null,
    revision: 1, confirmedRevision: null, status: "review", submission: null, receipt: null, legacyReceiptId: null, legacyReview: null };
}
/** A row that becomes a substitution loses its wine: that was the wine on the list, and another one came. The wine that came is chosen after that. */
export function editDeliveryRow(row: DeliveryRow, patch: DeliveryPatch): DeliveryRow {
  if (row.status !== "review") throw new Error("delivery_attempt_frozen");
  const substituted = patch.disposition === "substitution" && row.disposition !== "substitution";
  const next = deliveryRowSchema.parse({ ...row, ...(substituted ? { candidate: null, operationKey: null } : {}), ...patch });
  if (JSON.stringify(next) === JSON.stringify(row)) return row;
  return deliveryRowSchema.parse({ ...next, revision: row.revision + 1, confirmedRevision: null });
}
export function confirmDeliveryRow(row: DeliveryRow): DeliveryRow {
  if (row.status !== "review" || deliveryIssues(row).length) throw new Error("delivery_review_incomplete");
  return { ...row, confirmedRevision: row.revision };
}
/** The cost a request is sent with. `bound` once the server tied the two together. */
export type RowCost = { id: string; bound: boolean };
/** True when a frozen row belongs to this request: with this very cost, or without any. */
export function sentWith(row: DeliveryRow, cost?: RowCost): boolean {
  return row.costRecordId !== undefined ? row.costRecordId === cost?.id : cost === undefined || cost.bound; // A bound cost may be older than the mark.
}
export function prepareDeliveryRow(row: DeliveryRow, input: unknown, cost?: RowCost): DeliveryRow {
  const submission = deliverySubmissionSchema.parse(input);
  if (row.status === "prepared" || row.status === "legacy_pending" || row.status === "recorded" || row.status === "legacy_recorded" && row.submission !== null) {
    if (JSON.stringify(row.submission) !== JSON.stringify(submission)) throw new Error("delivery_attempt_conflict");
    if (!sentWith(row, cost) && row.receipt === null) throw new Error("delivery_cost_conflict");
    return row;
  }
  if (row.status !== "review" || deliveryIssues(row).length || row.confirmedRevision !== row.revision || row.accepted === "0"
    || submission.operationKey !== row.operationKey || submission.approvalId !== row.candidate?.approvalId || submission.packageId !== row.candidate?.packageId
    || submission.packageVolumeMl !== row.candidate?.volumeMl || String(submission.packageCount) !== row.accepted || submission.sourceRef !== row.sourceRef.trim()) throw new Error("delivery_review_incomplete");
  return { ...row, status: "prepared", submission, ...(cost ? { costRecordId: cost.id } : {}) };
}
export function recordDeliveryRow(row: DeliveryRow, submission: DeliverySubmission, receipt: NonNullable<DeliveryRow["receipt"]>): DeliveryRow {
  const prepared = prepareDeliveryRow(row, submission, row.costRecordId ? { id: row.costRecordId, bound: true } : undefined);
  if (receipt.operationKey !== prepared.operationKey || prepared.receipt && JSON.stringify(prepared.receipt) !== JSON.stringify(receipt)) throw new Error("delivery_ack_conflict");
  return { ...prepared, status: prepared.status === "legacy_pending" || prepared.status === "legacy_recorded" ? "legacy_recorded" : "recorded", receipt, legacyReceiptId: prepared.status === "legacy_pending" ? receipt.receiptId : prepared.legacyReceiptId };
}
/**
 * Returns a frozen (never recorded) row to explicit review. The operation key stays, so the caller must hold a `ReleaseProof`, or
 * replace the key right after. A receipt that had no row of its own keeps its count as one entered earlier: what was ordered and
 * what arrived was never written down.
 */
export function releaseDeliveryRow(row: DeliveryRow): DeliveryRow {
  if (row.status !== "prepared" && row.status !== "legacy_pending") throw new Error("delivery_release_unavailable");
  const { costRecordId: _cost, ...rest } = row;
  const legacyReview = row.status === "legacy_pending" && row.planned === "" && row.arrived === "" ? row.legacyReview ?? { product: row.product, packageCount: row.accepted, sourceRef: row.sourceRef } : row.legacyReview;
  return deliveryRowSchema.parse({ ...rest, legacyReview, status: "review", submission: null, confirmedRevision: null, revision: row.revision + 1 });
}
/**
 * Proof that no stock exists under a frozen row's key. `refused`: the ledger said so. `unsent`: this window froze the row, sent
 * nothing and its cost is not tied to it. `abandoned`: the server gave up this very cost record; for a row from before the mark,
 * the record must have been prepared for its key. Seeing a cost that is still a draft proves nothing: another window may be sending it.
 */
export type ReleaseProof = { kind: "refused" | "unsent"; operationKey: string } | { kind: "abandoned"; costRecordId: string; preparedFor: string | null };
export function isReleasedBy(row: DeliveryRow, proof: ReleaseProof): boolean {
  if (row.status !== "prepared" && row.status !== "legacy_pending") return false;
  if (proof.kind !== "abandoned") return row.operationKey === proof.operationKey;
  return row.costRecordId !== undefined ? row.costRecordId === proof.costRecordId : proof.preparedFor !== null && row.operationKey === proof.preparedFor;
}
export function zeroDeliveryRow(row: DeliveryRow): DeliveryRow {
  if (row.status !== "review" || row.accepted !== "0" || row.confirmedRevision !== row.revision || deliveryIssues(row).length) throw new Error("delivery_review_incomplete");
  return { ...row, status: "zero" };
}
const LEGACY_HEADER = "product,package_count,source_ref", FULL_HEADER = "product,planned,arrived,accepted,excluded,disposition,note,source_ref";
/** True for a list with exactly the columns of one of the two original formats. */
export function isOriginalFormat(text: string): boolean {
  try { return [LEGACY_HEADER, FULL_HEADER].includes(parseReceivingCsvTable(text)[0]?.join(",") ?? ""); } catch { return false; }
}
export function importDeliveryCsv(scope: ReceivingScope, text: string, uuid: () => string): DeliveryDraft {
  const cells = parseReceivingCsvTable(text), legacy = cells[0]?.join(",") === LEGACY_HEADER;
  if (!legacy && cells[0]?.join(",") !== FULL_HEADER) throw new Error("Use product,planned,arrived,accepted,excluded,disposition,note,source_ref or the legacy three-column headers.");
  if (cells.length < 2) throw new Error("Add at least one delivery row.");
  const rows = cells.slice(1).map((fields, index) => {
    if (fields.length !== (legacy ? 3 : 8)) throw new Error(`CSV row ${index + 2} has an unexpected number of cells.`);
    const values = fields.map(value => value.trim()), row = newDeliveryRow(uuid(), index + 2, values[0], values[legacy ? 2 : 7]);
    return deliveryRowSchema.parse(legacy ? { ...row, planned: values[1] } : { ...row, planned: values[1], arrived: values[2], accepted: values[3], excluded: values[4], disposition: values[5], note: values[6] });
  });
  return deliveryDraftSchema.parse({ version: 2, scope, kind: "csv", sourceText: text, activeRowId: null, rows });
}
