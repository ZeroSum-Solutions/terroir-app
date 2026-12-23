import { describe, expect, it } from "vitest";
import { bottle, id, scope, TestStorage } from "@/domains/custody/fixtures.test-helper";
import { createCountPlan, countPlanCoverage, countPlanSchema } from "@/domains/custody/count-plan";
import { bindCountPlanSession, readCountPlan, saveCountPlan, completeCountPlanSession, restartCountPlanSession, replaceResolvedCountPlan, resolveRejectedCountSlice, countPlanKey } from "@/domains/custody/count-plan-recovery";
import { exactBeginCountSchema, countSelectorKeys } from "@/domains/custody/count-selector";
import { physicalRequestSchema, matchesPhysicalReceipt } from "@/domains/custody/physical-request";
import {freshCountForm} from "@/domains/custody/count-form";
import {countRequestFromForm,countRequestMatchesForm,formForFrozenCountAttempt} from "@/domains/custody/count-attempt";
import type { StockWorkspace } from "@/domains/custody/stock-read";

const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Repeated wine",
  vintageKind: "unknown" as const, vintageYear: null, volumeMl: 750 };
export function observedStock(count: number): StockWorkspace {
  return { actorUserId: id(90), scope, context: { businessName: "Synthetic", venueName: "Synthetic" }, lots: [],
    bottles: Array.from({ length: count }, (_, i) => ({ bottle: { ...bottle, bottleId: id(100 + i) }, custodyLocationId: id(15), locationLabel: "Repeated place", identity })) };
}
let next = 20000;
const plan = (data: StockWorkspace) => createCountPlan(data, () => id(next++), "2026-10-15T06:00:00Z");
function sessionFor(record: ReturnType<typeof plan>, sessionId = id(19000)) {
  const slice = record.slices[record.currentIndex];
  return { version: 2 as const, kind: "count_session" as const, operationKey: slice.beginOperationKey, sessionId,
    cutoff: "2026-10-15T06:01:00Z", scope, bottles: observedStock(1).bottles.map(row => row.bottle), lots: [],
    display: { bottles: [{ bottleId: id(100), locationLabel: "Repeated place", wineName: "Repeated wine" }], lots: [] },
    selector: slice.selector, replayed: false };
}
describe("C10 source: exact bounded count coverage", () => {
  it.each([0, 1, 100, 101, 251])("plans every one of %i eligible identities once with100 bound", count => {
    const record = plan(observedStock(count)); const keys = record.slices.flatMap(slice => countSelectorKeys(slice.selector));
    expect(keys).toHaveLength(count); expect(new Set(keys).size).toBe(count);
    expect(record.slices).toHaveLength(Math.ceil(count / 100));
    expect(record.slices.every(slice => countSelectorKeys(slice.selector).length >= 1 && countSelectorKeys(slice.selector).length <= 100)).toBe(true);
    const coverage = countPlanCoverage(record); expect(coverage.observed).toBe(coverage.planned + coverage.excluded + coverage.unsupported);
    expect(coverage.fullVenueCompletion).toBe(false);
  });
  it("splits one lot across101 exact locations despite identical labels", () => {
    const data = observedStock(1); data.bottles[0].bottle = { ...data.bottles[0].bottle, status: "sealed", remainingMl: 750 };
    data.lots = Array.from({ length: 101 }, (_, i) => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId,
      custodyLocationId: id(500 + i), locationLabel: "Same bin label", packageCount: 1, packageVolumeMl: 750, materializedCount: 1, identity }));
    const record = plan(data); expect(record.slices.map(slice => slice.selector.lotLocations.length)).toEqual([100, 1]);
    expect(record.slices.flatMap(slice => slice.selector.lotLocations)).toHaveLength(101);
    expect(countPlanCoverage(record)).toMatchObject({ observed: 102, planned: 101, excluded: 0, unsupported: 1 });
  });
  it("lists oversized exact places and unprepared stock without excluding another eligible place", () => {
    const data = observedStock(1); data.bottles[0].bottle = { ...data.bottles[0].bottle, status: "sealed", remainingMl: 750 };
    data.lots = [1001, 1, 5].map((quantity, i) => ({ lotId: i === 2 ? id(800) : bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId,
      custodyLocationId: id(700 + i), locationLabel: "Identical", packageCount: quantity, packageVolumeMl: 750, materializedCount: 0, identity }));
    const record = plan(data); expect(countPlanCoverage(record)).toMatchObject({ observed: 4, planned: 1, unsupported: 3, excluded: 0 });
    expect(record.targets.filter(target => target.disposition === "unsupported").map(target => [target.key, target.quantity, target.reason])).toEqual([
      [`lot:${bottle.lotId}:${id(700)}`, 1001, expect.stringContaining("Above 1000")], [`lot:${id(800)}:${id(702)}`, 5, expect.stringContaining("Unprepared")],
      [`lot:${bottle.lotId}:${id(15)}`, 1, "Sealed bottles without a sealed lot/location balance"],
    ]);
    expect(record.slices[0].selector.lotLocations).toEqual([{ lotId: bottle.lotId, custodyLocationId: id(701) }]);
  });
  it("keeps exactly 1000 packages plannable, mixes bottles and lots across slice edges, and ignores observation order", () => {
    const data = observedStock(60); data.bottles.push({ bottle: { ...bottle, bottleId: id(9000), status: "sealed", remainingMl: 750 }, custodyLocationId: id(15), locationLabel: "Repeated place", identity });
    data.lots = Array.from({ length: 60 }, (_, i) => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(3000 + i),
      locationLabel: "Same", packageCount: i === 0 ? 1000 : 1, packageVolumeMl: 750, materializedCount: 1, identity }));
    const record = plan(data); expect(countPlanCoverage(record)).toMatchObject({ observed: 121, planned: 120, excluded: 0, unsupported: 1 });
    expect(record.slices.map(slice => countSelectorKeys(slice.selector).length)).toEqual([100, 20]);
    expect(record.slices.map(slice => [slice.selector.bottleIds.length, slice.selector.lotLocations.length])).toEqual([[60, 40], [0, 20]]);
    expect(record.slices[0].selector.lotLocations.some(row => row.custodyLocationId === id(3000))).toBe(true);
    const shuffled = { ...data, bottles: [...data.bottles].reverse(), lots: [...data.lots].reverse() };
    expect(plan(shuffled).slices.map(slice => slice.selector)).toEqual(record.slices.map(slice => slice.selector));
  });
  it("refuses an observation beyond the bounded workspace instead of truncating it", () => {
    expect(() => plan(observedStock(10001))).toThrow(expect.objectContaining({ name: "CustodyContractError", message: "invalid_contract" }));
    const full = observedStock(10000); full.lots = Array.from({ length: 10000 }, (_, i) => ({ lotId: bottle.lotId, tenantId: scope.tenantId, venueId: scope.venueId,
      custodyLocationId: id(20000 + i), locationLabel: "Same", packageCount: 1, packageVolumeMl: 750, materializedCount: 1, identity }));
    const record = plan(full); expect(record.slices).toHaveLength(200); expect(countPlanCoverage(record)).toMatchObject({ observed: 20000, planned: 20000 });
  });
  it("rejects duplicate extra omitted foreign and malformed exact selectors or coverage", () => {
    const exact = { version: 2, bottleIds: [id(100)], lotLocations: [] };
    for (const value of [{ ...exact, lotIds: [] }, { ...exact, version: "2" }, { ...exact, bottleIds: [id(100), id(100)] },
      { ...exact, bottleIds: Array.from({ length: 101 }, (_, i) => id(100 + i)) },
      { ...exact, lotLocations: [{ lotId: bottle.lotId, custodyLocationId: null }] }]) expect(exactBeginCountSchema.safeParse(value).success).toBe(false);
    const record = plan(observedStock(101));
    expect(() => countPlanSchema.parse({ ...record, slices: record.slices.slice(1) })).toThrow();
    expect(() => countPlanSchema.parse({ ...record, slices: [record.slices[0], record.slices[0]] })).toThrow();
    const session = sessionFor(plan(observedStock(1))); const request = physicalRequestSchema.parse({ version: 1, actorUserId: id(90), scope,
      operationKey: session.operationKey, action: "begin_count", command: session.selector });
    expect(matchesPhysicalReceipt(request, session)).toBe(true);
    for (const receipt of [{ ...session, selector: { ...session.selector, bottleIds: [id(999)] } }, { ...session, scope: { ...scope, venueId: id(999) } },
      { ...session, bottles: [] }, { ...session, bottles: [...session.bottles, session.bottles[0]] }, { ...session, version: 1 }]) expect(matchesPhysicalReceipt(request, receipt)).toBe(false);
  });
  it("reloads exact reviewed operation identities and archives only after explicit resolution", () => {
    const storage = new TestStorage(); const record = plan(observedStock(1)); record.slices[0].reviewed = true;
    const raw = saveCountPlan(storage, record, null); expect(readCountPlan(storage, id(90), scope).raw).toBe(raw);
    const session = sessionFor(record); bindCountPlanSession(storage, id(90), scope, session);
    const active = readCountPlan(storage, id(90), scope); expect(active.plan?.slices[0].sessionId).toBe(session.sessionId);
    expect(() => replaceResolvedCountPlan(storage, plan(observedStock(2)), active.raw)).toThrow();
    completeCountPlanSession(storage, id(90), scope, session);
    const completed = readCountPlan(storage, id(90), scope); expect(completed.plan?.slices[0].countOperationKey).toBe(record.slices[0].countOperationKey);
    replaceResolvedCountPlan(storage, plan(observedStock(2)), completed.raw);
    expect([...storage.values.values()]).toContain(completed.raw);
    const original = readCountPlan(storage, id(90), scope).raw!;
    storage.setItem(countPlanKey(id(91), scope), original);
    expect(() => readCountPlan(storage, id(91), scope)).toThrow();
    expect(readCountPlan(storage, id(90), scope).raw).toBe(original);
  });
  it("restarts a discarded part with fresh keys and preserves corrupt bytes instead of replanning over them", () => {
    const storage = new TestStorage(); const record = plan(observedStock(1)); record.slices[0].reviewed = true;
    saveCountPlan(storage, record, null); const session = sessionFor(record); bindCountPlanSession(storage, id(90), scope, session);
    restartCountPlanSession(storage, id(90), scope, session, () => id(next++)); const retired = readCountPlan(storage, id(90), scope);
    expect(retired.plan).toMatchObject({ currentIndex: 0, slices: [{ sessionId: null, status: "planned", reviewed: false, selector: record.slices[0].selector }] });
    expect(retired.plan?.slices[0].beginOperationKey).not.toBe(record.slices[0].beginOperationKey);
    expect(retired.plan?.slices[0].countOperationKey).not.toBe(record.slices[0].countOperationKey);
    expect(countPlanCoverage(retired.plan!).completeEligibleCoverage).toBe(false);
    expect(() => bindCountPlanSession(storage, id(90), scope, session)).toThrow(); expect(readCountPlan(storage, id(90), scope).raw).toBe(retired.raw);
    storage.setItem(retired.key, ""); expect(() => readCountPlan(storage, id(90), scope)).toThrow(); expect(storage.getItem(retired.key)).toBe("");
    expect(() => saveCountPlan(storage, record, null)).toThrow(); expect(storage.getItem(retired.key)).toBe("");
  });
  it("explicitly resolves only proven rejected begin attempts before replanning", () => {
    const storage = new TestStorage(); const record = plan(observedStock(1)); record.slices[0].reviewed = true;
    saveCountPlan(storage, record, null); const slice = record.slices[0];
    expect(() => resolveRejectedCountSlice(storage, id(90), scope, slice.beginOperationKey, slice.selector, "uncertain")).toThrow();
    expect(readCountPlan(storage, id(90), scope).plan?.currentIndex).toBe(0);
    resolveRejectedCountSlice(storage, id(90), scope, slice.beginOperationKey, slice.selector, "conflict");
    const resolved = readCountPlan(storage, id(90), scope); expect(resolved.plan?.slices[0]).toMatchObject({ status: "rejected", sessionId: null });
    expect(countPlanCoverage(resolved.plan!).counted).toBe(0);
    expect(() => replaceResolvedCountPlan(storage, plan(observedStock(2)), resolved.raw)).not.toThrow();
  });

});

it("binds every retained observation to the complete frozen command before retry or recorded presentation",()=>{
 const record=plan(observedStock(1)),form=freshCountForm(id(90),sessionFor(record));form.openTargets[id(100)]="350";const pending=countRequestFromForm(form,record.slices[0].countOperationKey);
 const conflicting={...form,openTargets:{...form.openTargets,[id(100)]:"300"}};expect(countRequestMatchesForm(form,pending)).toBe(true);expect(countRequestMatchesForm(conflicting,pending)).toBe(false);expect(formForFrozenCountAttempt(conflicting,pending)).toEqual(form);
 const wrongExpected=structuredClone(pending);wrongExpected.command.entries[0].expectedVersion++;expect(countRequestMatchesForm(form,wrongExpected)).toBe(false);expect(()=>formForFrozenCountAttempt(conflicting,wrongExpected)).toThrow();
});
