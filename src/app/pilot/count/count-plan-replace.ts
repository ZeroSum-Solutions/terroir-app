import type { CustodyScope } from "@/domains/custody/contract";
import type { CountPlan } from "@/domains/custody/count-plan";
import { countPlanKey, readCountPlan, replaceResolvedCountPlan, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "@/domains/custody/physical-recovery";

/**
 * A count that is starting, was refused, or started before its plan caught up needs the exact plan it was sent from.
 * This looks at what the device keeps, not at this screen, so a start from another tab counts too. Throws when it
 * can't be read.
 */
function planInUse(storage: RecoveryStorage | null, user: string, scope: CustodyScope): boolean {
  const { journal } = readPhysicalJournalSnapshot(storage, user, scope, "count");
  if (!journal) return false;
  if (journal.status !== "confirmed") return true;
  return journal.request.action === "begin_count"
    && readCountPlan(storage, user, scope).plan?.slices.some(slice => slice.beginOperationKey === journal.request.operationKey && slice.status === "planned") === true;
}
/** Saves a new plan over the one on screen. A count that starts in the same moment in another tab gets its plan back. */
export function writeNewCountPlan(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null, unstarted: boolean): string {
  const { actorUserId: user, scope } = plan;
  if (planInUse(storage, user, scope)) throw new Error("count_plan_in_use");
  const raw = (unstarted ? saveCountPlan : replaceResolvedCountPlan)(storage, plan, expectedRaw);
  if (readPhysicalJournalSnapshot(storage, user, scope, "count").journal?.status === "uncertain") {
    const key = countPlanKey(user, scope);
    if (storage!.getItem(key) === raw) { if (expectedRaw === null) storage!.removeItem(key); else storage!.setItem(key, expectedRaw); }
    throw new Error("count_plan_in_use");
  }
  return raw;
}
