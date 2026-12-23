import { editDeliveryRow, rechooseDeliveryRow, releaseDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { addRefusedReceipt, completePendingReceipt, readPendingReceipt } from "../pending-receipt";
import type { PilotScopeView, SubmitOutcome } from "../receiving-api";
import type { useDeliveryReview } from "../use-delivery-review";
import { refusal } from "./save-run";

type Rows = Pick<ReturnType<typeof useDeliveryReview>, "changeRows">;

/** Removes the browser's copy of a request. False when it couldn't, or when the copy is of another request. */
function clearCopy(scope: PilotScopeView, operationKey: string | null): boolean {
  const saved = readPendingReceipt(scope);
  if (saved.kind === "blocked" || saved.kind === "pending" && saved.operation.submission.operationKey !== operationKey) return false;
  return saved.kind === "none" || completePendingReceipt(scope, saved.operation);
}

/**
 * Opens a prepared row for changes again. The caller must know that nothing is in stock under the row's operation key,
 * or give the row a new one with `reopenRow`. The browser's copy of the request goes first: a copy left behind for a
 * row that is open again would stop the whole list. `rechoose` is only for a refusal that proves the wine is no longer approved: it
 * takes the wine and key away in the same write, and the refused key is kept before anything else, so that no tab can bring the request
 * back. When another tab kept that key first, nothing is written here: the row is that tab's to open, or the next reload's.
 */
export function releaseRow(scope: PilotScopeView, delivery: Rows, row: { id: string; operationKey: string | null }, cleared: () => void, rechoose = false): boolean {
  if (rechoose && !(row.operationKey && addRefusedReceipt(scope, row.operationKey)) || !clearCopy(scope, row.operationKey)) return false;
  cleared();
  return delivery.changeRows([row.id], (item) => item.status === "prepared" ? (rechoose ? rechooseDeliveryRow : releaseDeliveryRow)(item) : item);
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
export function rechooseRefused(scope: PilotScopeView, delivery: Pick<ReturnType<typeof useDeliveryReview>, "keptRows" | "rechoose">, operationKey: string,
  outcome: SubmitOutcome, cleared: () => void): { opened: boolean; message: string } | null {
  const no = refusal(outcome, true), row = delivery.keptRows().find((item) => item.operationKey === operationKey);
  if (!no || row?.status !== "prepared") return null;
  // The same order as in `releaseRow`. Once the key is kept, a reload opens the row whatever fails after it.
  const gone = addRefusedReceipt(scope, operationKey) && clearCopy(scope, operationKey); if (gone) cleared();
  const opened = gone && delivery.rechoose(row.id);
  // Not opened can also mean that another tab opened it and saved it since, so nothing is said about the stock.
  return { opened, message: opened ? `Nothing was added to stock. ${no.message} Your invoice number and quantities are kept.`
    : "This browser couldn’t check what became of this receipt. Reload this page before going on." };
}
