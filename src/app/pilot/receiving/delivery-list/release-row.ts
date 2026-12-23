import { editDeliveryRow, releaseDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { completePendingReceipt, readPendingReceipt } from "../pending-receipt";
import type { PilotScopeView } from "../receiving-api";
import { isWaiting } from "./save-run";
import type { useDeliveryReview } from "../use-delivery-review";

type Rows = Pick<ReturnType<typeof useDeliveryReview>, "changeRows">;

/**
 * Opens a frozen row for changes again. The caller must know that nothing is in stock under the row's operation key,
 * or give the row a new one with `reopenRow`. The browser's copy of the request goes first: a copy left behind for a
 * row that is open again would stop the whole list. `rechoose` also takes away a wine that can't be saved any more. That is
 * a second write, because storage takes a frozen row back only exactly as it was.
 */
export function releaseRow(scope: PilotScopeView, delivery: Rows, row: { id: string; operationKey: string | null }, cleared: () => void, rechoose = false): boolean {
  const saved = readPendingReceipt(scope);
  if (saved.kind === "blocked" || saved.kind === "pending" && saved.operation.submission.operationKey !== row.operationKey) return false;
  if (saved.kind === "pending" && !completePendingReceipt(scope, saved.operation)) return false;
  cleared();
  return delivery.changeRows([row.id], (item) => isWaiting(item) ? releaseDeliveryRow(item) : item)
    && (!rechoose || delivery.changeRows([row.id], (item) => editDeliveryRow(item, { candidate: null, operationKey: null })));
}

/** For a request the ledger will never take as it is: the person looked at the past receipts first. A later save is a new request, never the old one. */
export function reopenRow(scope: PilotScopeView, delivery: Rows, row: { id: string; operationKey: string | null }, cleared: () => void): boolean {
  return releaseRow(scope, delivery, row, cleared) && delivery.changeRows([row.id], (item) => editDeliveryRow(item, { operationKey: crypto.randomUUID() }));
}
