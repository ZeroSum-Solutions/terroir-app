import { editDeliveryRow, releaseDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { completePendingReceipt, readPendingReceipt } from "../pending-receipt";
import type { PilotScopeView, SubmitOutcome } from "../receiving-api";
import type { useDeliveryReview } from "../use-delivery-review";
import { refusal } from "./save-run";

type Rows = Pick<ReturnType<typeof useDeliveryReview>, "changeRows">;

/**
 * Opens a prepared row for changes again. The caller must know that nothing is in stock under the row's operation key,
 * or give the row a new one with `reopenRow`. The browser's copy of the request goes first: a copy left behind for a
 * row that is open again would stop the whole list. `rechoose` also takes away a wine that can't be saved any more. That is
 * a second write, because storage takes a prepared row back only exactly as it was.
 */
export function releaseRow(scope: PilotScopeView, delivery: Rows, row: { id: string; operationKey: string | null }, cleared: () => void, rechoose = false): boolean {
  const saved = readPendingReceipt(scope);
  if (saved.kind === "blocked" || saved.kind === "pending" && saved.operation.submission.operationKey !== row.operationKey) return false;
  if (saved.kind === "pending" && !completePendingReceipt(scope, saved.operation)) return false;
  cleared();
  return delivery.changeRows([row.id], (item) => item.status === "prepared" ? releaseDeliveryRow(item) : item)
    && (!rechoose || delivery.changeRows([row.id], (item) => editDeliveryRow(item, { candidate: null, operationKey: null })));
}

/** For a request the ledger will never take as it is: the person looked at the past receipts first. A later save is a new request, never the old one. */
export function reopenRow(scope: PilotScopeView, delivery: Rows, row: { id: string; operationKey: string | null }, cleared: () => void): boolean {
  return releaseRow(scope, delivery, row, cleared) && delivery.changeRows([row.id], (item) => editDeliveryRow(item, { operationKey: crypto.randomUUID() }));
}

/**
 * For a single receipt without a cost: when the answer proves that nothing is in stock because the wine is no longer approved, opens
 * its row in the entry form again, without the wine. Null for every other answer: the receipt then has to stay as it was sent.
 * It is always judged as sent before, so invalid details never open it. A row from before the delivery list can't be opened.
 */
export function rechooseRefused(scope: PilotScopeView, delivery: Pick<ReturnType<typeof useDeliveryReview>, "changeRows" | "keptRows" | "select">, operationKey: string,
  outcome: SubmitOutcome, cleared: () => void): { opened: boolean; message: string } | null {
  const no = refusal(outcome, true), row = delivery.keptRows().find((item) => item.operationKey === operationKey);
  if (!no || row?.status !== "prepared") return null;
  const opened = releaseRow(scope, delivery, row, cleared, no.rechoose) && delivery.select(row.id);
  return { opened, message: `Nothing was added to stock. ${opened ? `${no.message} Your invoice number and quantities are kept.`
    : "This wine is no longer approved for this venue, but this browser couldn’t open the receipt for changes. Reload this page before going on."}` };
}
