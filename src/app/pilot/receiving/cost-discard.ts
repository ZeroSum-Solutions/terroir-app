import { readDeliveryDraft } from "@/domains/pilot/receiving/delivery-storage";
import type { PrivateCostRecord } from "@/domains/pilot/receiving/cost-contract";
import type { ReceivingScope } from "@/domains/pilot/receiving/review-draft";
import { clearCostPointer, readCostPointer, readPrivateCost, saveCostPointer, type CostPointer } from "./cost-api";
import { readPendingReceipt } from "./pending-receipt";

export const DISCARD_UNFINISHED = "The unsent cost was discarded, but this browser couldn’t open its row for changes again. Finish discarding before you go on.";
export const CHANGED_ELSEWHERE = "This receipt changed in another window. Reload this page before you go on.";
/** Nothing can go on before these are dealt with, so an older message never hides them. */
export const comesFirst = (notice: string | null) => notice === DISCARD_UNFINISHED || notice === CHANGED_ELSEWHERE;
export class CostChangedElsewhere extends Error { constructor() { super("cost_changed_elsewhere"); this.name = "CostChangedElsewhere"; } }

/** The reference a window believes is stored: the one for the cost it holds, or none for a cost it saves first. */
type Believed = { id: string; revision: number } | null;
/** An answer about a cost counts only while the stored reference is still the one it was asked about. Another window may have moved on since. */
function unchanged(scope: ReceivingScope, believed: Believed) {
  const now = readCostPointer(scope); return believed ? now?.id === believed.id && now.revision === believed.revision : now === null;
}
/**
 * Points at a recovered or saved record, unless the stored reference is no longer the one believed. A save or prepare believes what its own window holds; a recovery or retry believes the reference it read before asking the server, and a later change to it is what this catches.
 * An empty reference can't tell "never set" from "set, discarded and cleared", so once it is stored the server is asked whether
 * the cost was discarded meanwhile. A discard marks the server first and clears the reference after, so this can't miss one.
 */
export async function keepRecoveredPointer(record: PrivateCostRecord, believed: Believed): Promise<boolean> {
  // Another window that only opened the receipt may have stored this very record first. That is this save, not a change, and the
  // reference is that window's too, so it is neither written nor taken back here.
  const now = readCostPointer(record.scope); if (now?.id === record.id && now.revision === record.revision && now.state === record.state) return true;
  if (!unchanged(record.scope, believed)) throw new CostChangedElsewhere();
  if (!saveCostPointer(record)) return false;
  if (believed) return true;
  // Without an answer the reference is taken back, so the window is where a lost answer leaves it: nothing kept yet, and trying again settles it.
  let seen: PrivateCostRecord | null; try { seen = await readPrivateCost(record.scope, record.id); } catch (error) { clearCostPointer(record.scope, record); throw error; }
  if (seen?.state === "abandoned") { clearCostPointer(record.scope, record); throw new CostChangedElsewhere(); }
  return true;
}
/**
 * Finishes a discard on this device, also when its answer was lost. Decided from what the browser has kept, never from what a window shows,
 * and in one go. The row goes back to review first: once the pointer is gone, nothing else would stop it from being sent without its cost.
 * When anything can't be read or kept, the pointer stays.
 */
export function finishCostDiscard(record: PrivateCostRecord, asked: CostPointer | null, release: (operationKey: string) => boolean | "stale"): "finished" | "unfinished" | "changed" {
  const scope = record.scope, operationKey = record.draft.attempt?.operationKey;
  try {
    if (asked?.id !== record.id || !unchanged(scope, asked)) return "changed";
    if (operationKey) {
      const copy = readPendingReceipt(scope); if (copy.kind === "blocked") return "unfinished";
      // A copy sent without a cost under this key may be in stock already, so its row stays as it was sent. The pointer goes once that is settled.
      if (copy.kind === "pending" && copy.operation.submission.operationKey === operationKey) return "finished";
      const sent = () => readDeliveryDraft(scope, () => crypto.randomUUID()).rows.some(row => row.operationKey === operationKey && (row.status === "prepared" || row.status === "legacy_pending"));
      // Still sent although this window had nothing to open, or its list is out of date: trying again here can't change that. Only a refused write is worth trying again.
      if (sent()) { const opened = release(operationKey); if (sent()) return opened === false ? "unfinished" : "changed"; }
    }
    return clearCostPointer(scope, asked) ? "finished" : "unfinished";
  } catch { return "unfinished"; }
}
