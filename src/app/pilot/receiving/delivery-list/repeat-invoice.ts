import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { normalizeIdentityText } from "@/domains/pilot/receiving/lookup";

/** A row that would add a wine again under an invoice number it already came in on. It warns; it never blocks. */
export type RepeatWarning = { rowId: string; sourceRow: number; /** With the number each one was really saved under. */ earlier: { packageCount: number; receivedAt: string; sourceRef: string }[]; alsoRows: number[] };
type PastReceipt = Pick<ReceiptHistoryRow, "packageId" | "sourceRef" | "reversed" | "packageCount" | "receivedAt">;

/** "INV-7", "inv 7" and "Inv7" are the same invoice to a person. */
function invoiceKey(sourceRef: string): string {
  return normalizeIdentityText(sourceRef) || sourceRef.trim().toLowerCase();
}

/** `rows` are about to be saved, `list` is the whole list, and `history` is null when past receipts can't be read. */
export function repeatWarnings(rows: readonly DeliveryRow[], list: readonly DeliveryRow[], history: readonly PastReceipt[] | null): RepeatWarning[] {
  const adding = rows.filter((row) => row.candidate && row.accepted !== "0");
  // Rows this list already saved are in the history; without one, the list is all there is to go by.
  const others = history ? adding : [...adding, ...list.filter((row) => row.status === "recorded" || row.status === "legacy_recorded")];
  return adding.flatMap((row) => {
    const same = (packageId: string | undefined, sourceRef: string) => packageId === row.candidate?.packageId && invoiceKey(sourceRef) === invoiceKey(row.sourceRef);
    const earlier = (history ?? []).filter((receipt) => !receipt.reversed && same(receipt.packageId, receipt.sourceRef))
      .map(({ packageCount, receivedAt, sourceRef }) => ({ packageCount, receivedAt, sourceRef: sourceRef.trim() }));
    const alsoRows = others.filter((other) => other.id !== row.id && same(other.candidate?.packageId, other.sourceRef)).map((other) => other.sourceRow);
    return earlier.length > 0 || alsoRows.length > 0 ? [{ rowId: row.id, sourceRow: row.sourceRow, earlier, alsoRows }] : [];
  });
}
