import type { BatchAction } from "@/domains/custody/batch-move";
import { readPendingBatch } from "@/domains/custody/batch-move.recovery";
import type { CustodyScope } from "@/domains/custody/contract";
import { readPhysicalJournal } from "@/domains/custody/physical-recovery";
import { readVenuePlaceRecovery } from "@/domains/custody/venue-place-recovery";

/**
 * Batch and single stock commands wait for each other's answers. These look at what this device keeps, so a request
 * from another tab counts too. A record that can't be read doesn't hold up the other kind: the server checks every
 * request against current stock, and the screen that owns the record says it can't be read.
 */
const answered = (read: () => boolean) => { try { return !read(); } catch { return true; } };

export function batchWaiting(actorUserId: string, scope: CustodyScope, actions: readonly BatchAction[] = ["move", "setup"]): boolean {
  return actions.some(action => !answered(() => readPendingBatch(action, actorUserId, scope) !== null));
}
/** Another request that has to be answered before a new batch of this kind is sent. */
export function otherWorkWaiting(action: BatchAction, actorUserId: string, scope: CustodyScope): boolean {
  return batchWaiting(actorUserId, scope, [action === "move" ? "setup" : "move"])
    || !answered(() => {
      const read = readPhysicalJournal(window.localStorage, actorUserId, scope, "service");
      return read.ok && (read.journal?.status === "prepared" || read.journal?.status === "uncertain");
    })
    || !answered(() => readVenuePlaceRecovery(actorUserId, scope).journal?.status === "uncertain");
}
