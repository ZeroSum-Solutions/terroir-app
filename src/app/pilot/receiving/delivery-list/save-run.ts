import { safeDeliverySubmission } from "@/domains/pilot/receiving/delivery-storage";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import type { PendingReceipt } from "../pending-receipt";
import { LISTED_TWICE, type ContextState, type LookupCandidateView, type ReceiptSubmission, type ReceiptView, type SubmitOutcome } from "../receiving-api";

/**
 * Saves the checked rows of a delivery one after another through the same steps as a single receipt: keep a copy in
 * the browser, send it, mark its row, clear the copy. A clear no, which proves that nothing went into stock, opens the
 * row again and the run goes on. Any other answer that is not a clear yes stops the run. A row
 * that was sent without an answer keeps its exact request, and the next run sends that same request first, so the
 * ledger recognises it and never adds it twice.
 */
export type SaveStop = {
  sourceRow: number; message: string;
  /** This browser failed to keep something, so nothing more may be sent until that is settled. */
  unkept: boolean;
  /** Sending the same request again can't help, and it may be in stock: the person has to look at past receipts. */
  stuck: boolean;
};
export type SaveRefusal = { sourceRow: number; message: string };
export type SaveResult = { saved: number; none: number; refused: SaveRefusal[]; stopped: SaveStop | null };
export type SavePorts = {
  /** False once the person, the venue or their access changed: the run then owns nothing any more. */
  live: () => boolean;
  /** Makes the row the current receipt, so an interrupted save comes back as exactly that receipt. */
  open: (row: DeliveryRow) => boolean;
  none: (row: DeliveryRow) => boolean;
  /** Asked about a wine right before its first send: a copy may have been added to the catalog since it was chosen. */
  twice?: (candidate: LookupCandidateView) => Promise<boolean>;
  prepare: (submission: ReceiptSubmission) => boolean;
  keep: (candidate: LookupCandidateView, submission: ReceiptSubmission) => PendingReceipt | null;
  send: (submission: ReceiptSubmission) => Promise<SubmitOutcome>;
  /** Opens the row for changes again. Only for a request that is proven not to be in stock. `rechoose` also takes away its wine, which can't be saved any more. */
  release: (row: DeliveryRow, rechoose?: boolean) => boolean;
  /** Asked once, after the waiting row is settled and before any other row is sent. False ends the run there, with the others untouched. */
  goOn?: () => Promise<boolean>;
  acknowledge: (submission: ReceiptSubmission, receipt: ReceiptView) => boolean;
  complete: (kept: PendingReceipt) => boolean;
  access: (state: ContextState) => void;
};

export const isWaiting = (row: DeliveryRow) => row.status === "prepared" || row.status === "legacy_pending";
/** Said for a row that is frozen for a cost this window doesn't have. Sending it without that cost would add it to stock at no cost. */
export const COST_ELSEWHERE = "This receipt is being saved with its cost in another window, so it wasn’t sent from here. Finish it there, or reload this page.";
/** Someone checked exactly these numbers, and nothing changed since. */
export const isChecked = (row: DeliveryRow) => row.status === "review" && row.confirmedRevision === row.revision;

/** A waiting row's own request is sent again as it was kept; it is never rebuilt from the row. */
function request(row: DeliveryRow, actorUserId: string): { candidate: LookupCandidateView; submission: ReceiptSubmission } | null {
  if (!row.candidate || !row.operationKey) return null;
  if (isWaiting(row)) return row.submission ? { candidate: row.candidate, submission: row.submission } : null;
  return { candidate: row.candidate, submission: safeDeliverySubmission({ operationKey: row.operationKey, approvalId: row.candidate.approvalId, packageId: row.candidate.packageId,
    packageCount: Number(row.accepted), packageVolumeMl: row.candidate.volumeMl, sourceRef: row.sourceRef.trim(), expectedActorUserId: actorUserId }) };
}

/**
 * Why a request is proven not to be in stock, or null when it may be. The ledger looks for the key before it looks at
 * the approval, so a withdrawn approval proves it for any request. Invalid details are refused before the ledger is
 * asked, so they prove it only for a request that was never sent before.
 */
export function refusal(outcome: SubmitOutcome, sentBefore: boolean): { message: string; rechoose: boolean } | null {
  if (outcome.kind !== "error") return null;
  if (outcome.refused === "not_approved") return { message: "This wine is no longer approved for this venue as it was when you chose it. Choose its wine again.", rechoose: true };
  return outcome.refused === "invalid" && !sentBefore ? { message: outcome.message, rechoose: false } : null;
}

/** Sends a waiting row first, then the others in list order. Returns null when the run stopped being this person's. */
export async function saveRows(rows: readonly DeliveryRow[], actorUserId: string, ports: SavePorts): Promise<SaveResult | null> {
  let saved = 0, none = 0;
  const refused: SaveRefusal[] = [];
  const stop = (row: DeliveryRow, message: string, unkept = false, stuck = false): SaveResult =>
    ({ saved, none, refused, stopped: { sourceRow: row.sourceRow, message, unkept, stuck } });
  let asking = rows.some(isWaiting) ? ports.goOn : undefined;
  for (const row of [...rows.filter(isWaiting), ...rows.filter((item) => !isWaiting(item))]) {
    if (!ports.live()) return null;
    if (asking && !isWaiting(row)) {
      const goOn = await asking(); asking = undefined;
      if (!ports.live()) return null;
      if (!goOn) break;
    }
    if (!isWaiting(row) && row.accepted === "0") {
      if (!ports.none(row)) return stop(row, "This browser couldn’t keep the row with none accepted. Nothing was added to stock for it.", true);
      none += 1;
      continue;
    }
    if (row.costRecordId !== undefined) return stop(row, COST_ELSEWHERE);
    const asked = request(row, actorUserId);
    if (!asked) return stop(row, "This row has no wine yet, so it wasn’t sent. Choose its wine and check it again.");
    if (!isWaiting(row) && ports.twice) {
      const twice = await ports.twice(asked.candidate);
      if (!ports.live()) return null;
      if (twice) { refused.push({ sourceRow: row.sourceRow, message: LISTED_TWICE }); continue; }
    }
    if (!isWaiting(row) && !ports.open(row)) return stop(row, "This browser couldn’t keep a copy of this receipt, so it wasn’t sent.", true);
    if (!ports.prepare(asked.submission)) return stop(row, "This row changed or couldn’t be kept in this browser, so it wasn’t sent. Check it again.");
    const kept = ports.keep(asked.candidate, asked.submission);
    if (!kept) {
      if (isWaiting(row)) return stop(row, "This browser couldn’t check its copy of this receipt, so it wasn’t sent again. An earlier try may already be in stock.", true);
      return stop(row, ports.release(row) ? "This browser couldn’t keep a copy of this receipt, so it wasn’t sent."
        : "This browser couldn’t keep a copy of this receipt, so it wasn’t sent. It couldn’t open the row for changes again either.", true);
    }
    if (!ports.live()) return null;
    const outcome = await ports.send(kept.submission);
    if (!ports.live()) return null;
    if (outcome.kind === "context") { ports.access(outcome.state); return null; }
    const no = refusal(outcome, isWaiting(row));
    if (no) {
      if (!ports.release(row, no.rechoose)) return stop(row, `${no.message} Nothing was added to stock for it, but this browser couldn’t open the row for changes again.`, true);
      refused.push({ sourceRow: row.sourceRow, message: no.message });
      continue;
    }
    if (outcome.kind === "conflict" || outcome.kind === "error" && outcome.refused) {
      return stop(row, `${outcome.message} An earlier try may already be in stock.`, false, true);
    }
    if (outcome.kind !== "recorded") return stop(row, `${outcome.message} This receipt may already be in stock, and sending it again won’t add it twice.`);
    if (!ports.acknowledge(kept.submission, outcome.receipt)) {
      return stop(row, "This receipt is in stock, but this browser couldn’t mark its row as saved. Sending it again won’t add it twice.", true);
    }
    saved += 1;
    if (!ports.complete(kept)) return stop(row, "This receipt is in stock, but this browser couldn’t clear its own copy. Reload this page before saving more.", true);
  }
  return { saved, none, refused, stopped: null };
}
