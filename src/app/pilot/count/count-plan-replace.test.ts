import { beforeEach, describe, expect, it } from "vitest";
import { createCountPlan, type CountPlan } from "@/domains/custody/count-plan";
import { countPlanKey, readCountPlan, saveCountPlan } from "@/domains/custody/count-plan-recovery";
import { stock, waitingLot } from "@/domains/custody/batch-move.test-helper";
import { TestStorage } from "@/domains/custody/fixtures.test-helper";
import { canonicalPhysicalRequest } from "@/domains/custody/physical-request";
import { physicalRecoveryKey } from "@/domains/custody/physical-recovery";
import { id, scope, user } from "@/domains/custody/venue-place.fixtures.test-helper";
import { writeNewCountPlan } from "./count-plan-replace";

let next = 5000, storage: TestStorage, old: CountPlan, oldRaw: string;
const make = (lots = [waitingLot(id(25), 4)]) => createCountPlan(stock(lots), () => id(next++), "2026-12-15T06:00:00Z");
const planKey = countPlanKey(user, scope), journalKey = physicalRecoveryKey(user, scope, "count");
const begin = (plan: CountPlan) => {
  const slice = plan.slices[0], request = { version: 1, actorUserId: user, scope, operationKey: slice.beginOperationKey, action: "begin_count", command: slice.selector } as Parameters<typeof canonicalPhysicalRequest>[0];
  return JSON.stringify({ version: 1, request, canonicalRequest: canonicalPhysicalRequest(request), status: "uncertain" });
};
beforeEach(() => { storage = new TestStorage(); old = make(); oldRaw = saveCountPlan(storage, old, null); });

describe("saving a new count plan over the one on screen", () => {
  it("replaces a plan no count was started from", () => {
    const plan = make([]); const raw = writeNewCountPlan(storage, plan, oldRaw, true);
    expect(storage.getItem(planKey)).toBe(raw); expect(readCountPlan(storage, user, scope).plan).toEqual(plan);
  });
  it("leaves the plan alone while a count start has no answer", () => {
    storage.setItem(journalKey, begin(old));
    expect(() => writeNewCountPlan(storage, make([]), oldRaw, true)).toThrow("count_plan_in_use"); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it("leaves the plan alone when what is kept about the count can’t be read", () => {
    storage.setItem(journalKey, "{half");
    expect(() => writeNewCountPlan(storage, make([]), oldRaw, true)).toThrow(); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it("won’t write over a plan another tab changed", () => {
    expect(() => writeNewCountPlan(storage, make([]), `${oldRaw} `, true)).toThrow("count_plan_changed"); expect(storage.getItem(planKey)).toBe(oldRaw);
  });
  it.each([true, false])("puts things back when a count starts during the write (plan before: %s)", (hadPlan) => {
    if (!hadPlan) storage.removeItem(planKey);
    const write = storage.setItem.bind(storage), entry = begin(old); let raced = false;
    storage.setItem = (key, value) => { write(key, value); if (key === planKey && !raced) { raced = true; write(journalKey, entry); } };
    expect(() => writeNewCountPlan(storage, make([]), hadPlan ? oldRaw : null, true)).toThrow("count_plan_in_use");
    expect(storage.getItem(planKey)).toBe(hadPlan ? oldRaw : null); expect(storage.getItem(journalKey)).toBe(entry);
  });
});
