import type { CustodyScope } from "@/domains/custody/contract";
import type { CountPlan } from "@/domains/custody/count-plan";
import { readCountPlan, replaceResolvedCountPlan, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "@/domains/custody/physical-recovery";
import { takeStockTurn } from "@/domains/custody/stock-turn";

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
/** Another tab has the turn. The plan on this device is as it was. */
export const PLAN_TURN_BUSY = "count_plan_turn_busy";
/**
 * Saves a plan over the one on screen. A count is kept in the same turn, so a start in another tab is either seen here
 * or finds the new plan and sends nothing. `current`: whether this screen may still write, asked again in the turn.
 */
export async function writeNewCountPlan(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null, unstarted: boolean, current: () => boolean = () => true): Promise<string> {
  const { actorUserId: user, scope } = plan, turn = await takeStockTurn(user, scope);
  try {
    if (turn.state === "busy") throw new Error(PLAN_TURN_BUSY);
    if (!current()) throw new Error("count_plan_not_current");
    if (planInUse(storage, user, scope)) throw new Error("count_plan_in_use");
    return (unstarted ? saveCountPlan : replaceResolvedCountPlan)(storage, plan, expectedRaw);
  } finally { turn.release(); }
}
