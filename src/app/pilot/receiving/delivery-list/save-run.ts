import { safeDeliverySubmission } from "@/domains/pilot/receiving/delivery-storage";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { PendingReceipt } from "../pending-receipt";
import type { ContextState, LookupCandidateView, ReceiptSubmission, ReceiptView, SubmitOutcome } from "../receiving-api";

/**
 * Saves the checked rows of a delivery one after another through the same steps as a single receipt: keep a copy in
 * the browser, send it, mark its row, clear the copy. The first answer that is not a clear yes stops the run. A row
 * that was sent without an answer keeps its exact request, and the next run sends that same request first, so the
 * ledger recognises it and never adds it twice.
 */
export type SaveStop = {
  sourceRow: number; message: string;
  /** The row was sent, now or earlier, and may already be in stock. */
  sent: boolean;
  /** This browser failed to keep something, so nothing more may be sent until that is settled. */
  unkept: boolean;
};
export type SaveResult = { saved: number; none: number; stopped: SaveStop | null };
export type SavePorts = {
  /** False once the person, the venue or their access changed: the run then owns nothing any more. */
  live: () => boolean;
  /** Makes the row the current receipt, so an interrupted save comes back as exactly that receipt. */
  open: (row: DeliveryRow) => boolean;
  none: (row: DeliveryRow) => boolean;
  prepare: (submission: ReceiptSubmission) => boolean;
  keep: (candidate: LookupCandidateView, submission: ReceiptSubmission) => PendingReceipt | null;
  send: (submission: ReceiptSubmission) => Promise<SubmitOutcome>;
  acknowledge: (submission: ReceiptSubmission, receipt: ReceiptView) => boolean;
  complete: (kept: PendingReceipt) => boolean;
  access: (state: ContextState) => void;
};

export const isWaiting = (row: DeliveryRow) => row.status === "prepared" || row.status === "legacy_pending";
/** Someone checked exactly these numbers, and nothing changed since. */
export const isChecked = (row: DeliveryRow) => row.status === "review" && row.confirmedRevision === row.revision;

/** A waiting row's own request is sent again as it was kept; it is never rebuilt from the row. */
function request(row: DeliveryRow, actorUserId: string): { candidate: LookupCandidateView; submission: ReceiptSubmission } | null {
  if (!row.candidate || !row.operationKey) return null;
  if (isWaiting(row)) return row.submission ? { candidate: row.candidate, submission: row.submission } : null;
  return { candidate: row.candidate, submission: safeDeliverySubmission({ operationKey: row.operationKey, approvalId: row.candidate.approvalId, packageId: row.candidate.packageId,
    packageCount: Number(row.accepted), packageVolumeMl: row.candidate.volumeMl, sourceRef: row.sourceRef.trim(), expectedActorUserId: actorUserId }) };
}

/** Sends a waiting row first, then the others in list order. Returns null when the run stopped being this person's. */
export async function saveRows(rows: readonly DeliveryRow[], actorUserId: string, ports: SavePorts): Promise<SaveResult | null> {
  let saved = 0, none = 0;
  const stop = (row: DeliveryRow, message: string, how: Partial<SaveStop> = {}): SaveResult =>
    ({ saved, none, stopped: { sourceRow: row.sourceRow, message, sent: isWaiting(row), unkept: false, ...how } });
  for (const row of [...rows.filter(isWaiting), ...rows.filter((item) => !isWaiting(item))]) {
    if (!ports.live()) return null;
    if (!isWaiting(row) && row.accepted === "0") {
      if (!ports.none(row)) return stop(row, "This browser couldn’t keep the row with none accepted. Nothing was added to stock for it.", { unkept: true });
      none += 1;
      continue;
    }
    const asked = request(row, actorUserId);
    if (!asked) return stop(row, "This row has no wine yet, so it wasn’t sent. Choose its wine and check it again.");
    if (!isWaiting(row) && !ports.open(row)) return stop(row, "This browser couldn’t keep a copy of this receipt, so it wasn’t sent.", { unkept: true });
    if (!ports.prepare(asked.submission)) return stop(row, "This row changed or couldn’t be kept in this browser, so it wasn’t sent. Check it again.");
    const kept = ports.keep(asked.candidate, asked.submission);
    if (!kept) return stop(row, isWaiting(row) ? "This browser couldn’t check its copy of this receipt, so it wasn’t sent again. An earlier try may already be in stock."
      : "This browser couldn’t keep a copy of this receipt, so it wasn’t sent.", { unkept: true });
    if (!ports.live()) return null;
    const outcome = await ports.send(kept.submission);
    if (!ports.live()) return null;
    if (outcome.kind === "context") { ports.access(outcome.state); return null; }
    if (outcome.kind !== "recorded") return stop(row, outcome.message, { sent: true });
    if (!ports.acknowledge(kept.submission, outcome.receipt)) {
      return stop(row, "This receipt is in stock, but this browser couldn’t mark its row as saved. Sending it again won’t add it twice.", { sent: true, unkept: true });
    }
    saved += 1;
    if (!ports.complete(kept)) return stop(row, "This receipt is in stock, but this browser couldn’t clear its own copy. Reload this page before saving more.", { unkept: true });
  }
  return { saved, none, stopped: null };
}
