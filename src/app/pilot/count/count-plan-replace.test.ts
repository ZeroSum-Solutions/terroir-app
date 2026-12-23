import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCountPlan, type CountPlan } from "@/domains/custody/count-plan";
import { countPlanKey, readCountPlan, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { TestStorage } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest, physicalRequestSchema } from "@/domains/custody/physical-request";
import { prepareCountDispatch } from "@/domains/custody/count-dispatch";
import { physicalRecoveryKey, readPhysicalJournalSnapshot } from "@/domains/custody/physical-recovery";
import { takeStockTurn } from "@/domains/custody/stock-turn";
import { installTestLocks } from "@/domains/custody/stock-turn.test-helper";
import { id, scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { PLAN_TURN_BUSY, writeNewCountPlan } from "./count-plan-replace";

let next = 5000, storage: TestStorage, old: CountPlan, oldRaw: string;
const make = (lots = [waitingLot(id(25), 4)]) => createCountPlan(stock(lots), () => id(next++), "2026-12-15T06:00:00Z");
const planKey = countPlanKey(user, scope), journalKey = physicalRecoveryKey(user, scope, "count");
let locks: ReturnType<typeof installTestLocks> | null = null;
/** What a tab keeps about a count started from this plan, in each way it can stand. */
const begun = (plan: CountPlan, status: string) => {
  const slice = plan.slices[0], request = physicalRequestSchema.parse({ version: 1, actorUserId: user, scope, operationKey: slice.beginOperationKey, action: "begin_count", command: slice.selector });
  if (request.action !== "begin_count" || request.command.version !== 2) throw new Error("fixture");
  const selector = request.command, receipt = { version: 2, kind: "count_session", operationKey: request.operationKey, sessionId: id(500), cutoff: "2026-12-15T06:00:00Z", scope, bottles: [],
    lots: selector.lotLocations.map((pair) => ({ ...pair, packageCount: 3, postingVersion: 1 })), display: { bottles: [], lots: selector.lotLocations.map((pair) => ({ ...pair, locationLabel: "Bin", wineName: "Wine" })) }, selector, replayed: false };
  return JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status, ...(status === "confirmed" ? { receipt } : {}) });
};
beforeEach(() => { storage = new TestStorage(); old = make(); oldRaw = saveCountPlan(storage, old, null); });

afterEach(() => { locks?.remove(); locks = null; });

describe("saving a new count plan over the one on screen", () => {
  it("replaces a plan no count was started from", async () => {
    const plan = make([]); const raw = await writeNewCountPlan(storage, plan, oldRaw, true);
    expect(storage.getItem(planKey)).toBe(raw); expect(readCountPlan(storage, user, scope).plan).toEqual(plan);
  });
  it("leaves the plan alone when what is kept about the count can’t be read", async () => {
    storage.setItem(journalKey, "{half");
    await expect(writeNewCountPlan(storage, make([]), oldRaw, true)).rejects.toThrow(); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it("won’t write over a plan another tab changed", async () => {
    await expect(writeNewCountPlan(storage, make([]), `${oldRaw} `, true)).rejects.toThrow("count_plan_changed"); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it.each(["uncertain", "confirmed", "stale", "conflict"])("waits for a start in another tab, and leaves its plan alone however that ended (%s)", async (status) => {
    locks = installTestLocks(); const turn = await takeStockTurn(user, scope), write = writeNewCountPlan(storage, make([]), oldRaw, true); write.catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 5)); expect(storage.getItem(planKey)).toBe(oldRaw);
    storage.setItem(journalKey, begun(old, status)); turn.release();
    await expect(write).rejects.toThrow("count_plan_in_use"); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it("lands after a start that already has the turn, and is refused", async () => {
    locks = installTestLocks(); const request = physicalRequestSchema.parse(JSON.parse(begun(old, "uncertain")).request); let write: Promise<unknown> = Promise.resolve(), checks = 0;
    const guard = () => { if (++checks === 3) { write = writeNewCountPlan(storage, make([]), oldRaw, true); write.catch(() => undefined); } return true; };
    await prepareCountDispatch(storage, request, readPhysicalJournalSnapshot(storage, user, scope, "count"), guard, async () => "a".repeat(64));
    expect(checks).toBe(3); await expect(write).rejects.toThrow("count_plan_in_use"); expect(storage.getItem(planKey)).toBe(oldRaw); expect(storage.getItem(journalKey)).toContain("uncertain");
  });
  it("writes nothing while another tab keeps the turn, or once this screen may not write any more", async () => {
    locks = installTestLocks(); const turn = await takeStockTurn(user, scope); locks.giveUpAfter(5);
    await expect(writeNewCountPlan(storage, make([]), oldRaw, true)).rejects.toThrow(PLAN_TURN_BUSY); turn.release();
    await expect(writeNewCountPlan(storage, make([]), oldRaw, true, () => false)).rejects.toThrow("count_plan_not_current"); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
});
