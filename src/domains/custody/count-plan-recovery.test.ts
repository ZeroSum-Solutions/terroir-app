import { describe, expect, it } from "vitest";
import { compareCountPlan, countPlanCoverage, createCountPlan, type CountPlan } from "./count-plan";
import { bindCountPlanSession, completeCountPlanSession, completeSentCountSlice, countPlanKey, editCountPlan, readCountPlan, replaceResolvedCountPlan, resolveRejectedCountSlice, restartCountPlanSession, restartSentCountSlice, saveCountPlan } from "./count-plan-recovery";
import { parseCountPlan, serializeCountPlan } from "./count-plan-storage";
import type { CountSession } from "./count-session";
import { bottle, id, scope, TestStorage } from "./fixtures.test-helper";
import { confirmPhysicalRequest, freezePhysicalRequest, retainPhysicalOutcome } from "./physical-recovery";
import type { PhysicalRequest } from "./physical-request";
import type { StockWorkspace } from "./stock-read";

const user = id(90), RACK = id(15);
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Producer with an ordinary name", wineName: "Wine with an ordinary name", vintageKind: "year" as const, vintageYear: 2021, volumeMl: 750 };
/** `lots` deliveries of different wines, each with one sealed bottle, and `open` open bottles. */
function stock(lots: number, open = 0): StockWorkspace {
  const rows = Array.from({ length: lots }, (_, i) => ({ lotId: id(30000 + i), custodyLocationId: RACK, locationLabel: "Back rack", identity: { ...identity, packageId: id(60000 + i) } }));
  return { actorUserId: user, scope, context: { businessName: "Synthetic", venueName: "Synthetic" },
    bottles: [...Array.from({ length: open }, (_, i) => ({ bottle: { ...bottle, bottleId: id(100 + i) }, custodyLocationId: RACK, locationLabel: "Back rack", identity })),
      ...rows.map((row, i) => ({ bottle: { ...bottle, bottleId: id(100000 + i), lotId: row.lotId, status: "sealed" as const, remainingMl: 750, stateVersion: 0 }, custodyLocationId: RACK, locationLabel: "Back rack", identity: row.identity }))],
    lots: rows.map(row => ({ ...row, tenantId: scope.tenantId, venueId: scope.venueId, packageCount: 1, packageVolumeMl: 750, materializedCount: 1 })) };
}
let next = 300000;
const uuid = () => id(next++), plan = (data: StockWorkspace) => createCountPlan(data, uuid, "2026-12-20T06:00:00Z");
/** The answer to the start of a plan's first part of open bottles. */
function sessionFor(made: CountPlan, index = 0): CountSession {
  const slice = made.slices[index];
  return { version: 2, kind: "count_session", operationKey: slice.beginOperationKey, sessionId: id(9000 + index), cutoff: "2026-12-20T06:01:00Z", scope, lots: [], replayed: false, selector: slice.selector,
    bottles: slice.selector.bottleIds.map(bottleId => ({ ...bottle, bottleId })), display: { bottles: slice.selector.bottleIds.map(bottleId => ({ bottleId, locationLabel: "Back rack", wineName: "Wine" })), lots: [] } };
}
const beginFor = (made: CountPlan): PhysicalRequest => ({ version: 1, actorUserId: user, scope, operationKey: made.slices[0].beginOperationKey, action: "begin_count", command: made.slices[0].selector });
const saved = (storage: TestStorage) => readCountPlan(storage, user, scope);

describe("what a plan names", () => {
  it("names a sealed bottle whose delivery has no total at its place, so coverage can’t be complete without a trace", () => {
    const data = stock(2, 1); data.lots = data.lots.slice(1); data.bottles.push({ ...data.bottles[1], bottle: { ...data.bottles[1].bottle, bottleId: id(100009) } });
    const made = plan(data);
    expect(made.targets.filter(target => target.disposition === "unsupported")).toEqual([expect.objectContaining({ key: `lot:${id(30000)}:${RACK}`, quantity: 2, reason: "Sealed bottles without a sealed lot/location balance" })]);
    expect(countPlanCoverage(made)).toMatchObject({ planned: 2, unsupported: 1 });
    const done: CountPlan = { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] };
    expect(countPlanCoverage(done)).toMatchObject({ planned: 2, counted: 2, completeEligibleCoverage: false });
    const whole = plan(stock(2, 1)); expect(countPlanCoverage({ ...whole, currentIndex: 1, slices: [{ ...whole.slices[0], status: "complete", sessionId: id(1) }] }).completeEligibleCoverage).toBe(true);
  });
  it("plans a delivery that was set up and counted down to none, and leaves one never set up out", () => {
    const data = stock(2); data.bottles = []; data.lots = data.lots.map((row, i) => ({ ...row, packageCount: 0, materializedCount: 0, ...(i === 0 ? { setUpBefore: true } : {}) }));
    expect(plan(data).targets.map(target => [target.lotId, target.disposition])).toEqual([[id(30000), "planned"], [id(30001), "unsupported"]]);
  });
  it("says what stock gained and what is still to count that stock no longer has", () => {
    const made = plan(stock(3, 1));
    expect(compareCountPlan(made, stock(3, 1))).toEqual({ added: 0, removed: 0 });
    expect(compareCountPlan(made, stock(5, 1))).toEqual({ added: 2, removed: 0 });
    expect(compareCountPlan(made, stock(2))).toEqual({ added: 0, removed: 2 });
    const done: CountPlan = { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] };
    expect(compareCountPlan(done, stock(2))).toEqual({ added: 0, removed: 0 });
  });
  it("doesn’t call a delivery never set up, or changed, when whether it was couldn’t be checked", () => {
    const emptied = (setUpBefore: true | null | undefined) => { const data = stock(1); data.bottles = []; data.lots = data.lots.map(row => ({ ...row, packageCount: 0, materializedCount: 0, ...(setUpBefore === undefined ? {} : { setUpBefore }) }) as StockWorkspace["lots"][number]); return data; };
    const reason = (data: StockWorkspace) => plan(data).targets[0], unchecked = reason(emptied(null));
    expect(unchecked.disposition).toBe("unsupported"); expect(unchecked.reason).not.toBe(reason(emptied(undefined)).reason);
    expect(compareCountPlan(plan(emptied(true)), emptied(null))).toEqual({ added: 0, removed: 0 }); expect(compareCountPlan(plan(emptied(true)), emptied(undefined))).toEqual({ added: 0, removed: 1 });
  });
  it("says a sealed total went missing, once, also after its part was recorded", () => {
    const made = plan(stock(2, 1)), now = stock(2, 1); now.lots = now.lots.slice(1);
    const done: CountPlan = { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] };
    expect(compareCountPlan(done, now)).toEqual({ added: 1, removed: 0 }); expect(compareCountPlan(made, now)).toEqual({ added: 0, removed: 1 });
    expect(compareCountPlan(plan(now), now)).toEqual({ added: 0, removed: 0 });
  });
});

describe("a plan fits the device", () => {
  it("saves 10,000 deliveries in well under a third of the space a browser gives a site, and reads them back exactly", () => {
    const made = plan(stock(10000)), raw = serializeCountPlan(made);
    expect(made.slices).toHaveLength(100); expect(raw.length).toBeLessThan(1_500_000); expect(JSON.stringify(made).length).toBeGreaterThan(4_000_000);
    expect(parseCountPlan(raw)).toEqual(made);
  });
  it("still fits when no two of the 10,000 deliveries share a wine or a place", () => {
    const data = stock(10000); data.bottles = [];
    data.lots = data.lots.map((row, i) => ({ ...row, custodyLocationId: id(500000 + i), locationLabel: `Cellar aisle and shelf number ${i}`, identity: { ...row.identity, wineName: `Wine with an ordinary name ${i}` } }));
    const made = plan(data), raw = serializeCountPlan(made);
    expect(raw.length).toBeLessThan(2_000_000); expect(parseCountPlan(raw)).toEqual(made);
  });
  it("plans every line of a full workspace that also holds a finished bottle", () => {
    const data = stock(10000); data.bottles.push({ ...data.bottles[0], bottle: { ...bottle, bottleId: id(1), status: "closed", remainingMl: 0 } });
    expect(plan(data).targets).toHaveLength(10000);
  });
  it("keeps an ordinary plan in the format every version reads, and loads one that still lists sealed bottles as left out", () => {
    const made = plan(stock(2)), old: CountPlan = { ...made, targets: [...made.targets, { key: `bottle:${id(100000)}`, kind: "bottle", bottleId: id(100000), lotId: id(30000), custodyLocationId: RACK, label: "Back rack · Wine",
      quantity: 750, disposition: "excluded", reason: "Sealed identity: counted through its lot/location" }] };
    expect(serializeCountPlan(made)).toBe(JSON.stringify(made));
    const storage = new TestStorage(); storage.setItem(countPlanKey(user, scope), JSON.stringify(old));
    expect(saved(storage).plan).toEqual(old); expect(storage.getItem(countPlanKey(user, scope))).toBe(JSON.stringify(old));
  });
  it("keeps the two newest finished plans and never touches another place’s", () => {
    const storage = new TestStorage(); Object.defineProperty(storage, "length", { get: () => storage.values.size }); Object.assign(storage, { key: (at: number) => [...storage.values.keys()][at] ?? null });
    const other = `${countPlanKey(user, { ...scope, venueId: id(77) })}:archive:${id(1)}`; storage.setItem(other, "kept");
    let raw: string | null = null; const finished: string[] = [];
    for (let round = 0; round < 6; round++) {
      const made = { ...plan(stock(1)), observedAt: `2026-12-2${round}T06:00:00Z` };
      raw = replaceResolvedCountPlan(storage, made, raw);
      raw = saveCountPlan(storage, { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] }, raw); finished.push(raw);
    }
    const archives = [...storage.values.entries()].filter(([key]) => key.startsWith(`${countPlanKey(user, scope)}:archive:`)).map(([, value]) => value);
    expect(archives.sort()).toEqual(finished.slice(3, 5).sort()); expect(storage.getItem(other)).toBe("kept");
  });
  it("lets go of an older finished plan when the device is full, instead of refusing a new count, and of nothing else", () => {
    const storage = new TestStorage(), at = countPlanKey(user, scope); let room = Infinity;
    Object.defineProperty(storage, "length", { get: () => storage.values.size }); Object.assign(storage, { key: (index: number) => [...storage.values.keys()][index] ?? null });
    const write = storage.setItem.bind(storage);
    storage.setItem = (key: string, value: string) => { const used = [...storage.values].reduce((sum, [name, text]) => sum + (name === key ? 0 : text.length), 0); if (used + value.length > room) throw new DOMException("full", "QuotaExceededError"); write(key, value); };
    const finish = (made: CountPlan, raw: string | null) => saveCountPlan(storage, { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] }, replaceResolvedCountPlan(storage, made, raw));
    storage.setItem("unanswered", "x".repeat(200));
    const raw = finish(plan(stock(1)), finish(plan(stock(1)), null));
    room = 200 + raw.length * 2.5; const made = plan(stock(1)); replaceResolvedCountPlan(storage, made, raw);
    expect(saved(storage).plan).toEqual(made); expect(storage.getItem("unanswered")).toHaveLength(200);
    expect([...storage.values].filter(([key]) => key.startsWith(`${at}:archive:`)).map(([, value]) => value)).toEqual([raw]);
    // The copy just made goes too when only the larger new plan has no room beside it.
    const done = saveCountPlan(storage, { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "complete", sessionId: id(1) }] }, saved(storage).raw), larger = plan(stock(3));
    room = 200 + 2 * done.length + 10; expect(serializeCountPlan(larger).length).toBeGreaterThan(done.length + 10);
    replaceResolvedCountPlan(storage, larger, done); expect(saved(storage).plan).toEqual(larger);
    expect([...storage.values.keys()].filter(key => key.startsWith(`${at}:archive:`))).toEqual([]);
    // Without room even then, the finished plan stays exactly as it was and nothing unanswered is given up.
    const full = saveCountPlan(storage, { ...larger, currentIndex: 1, slices: [{ ...larger.slices[0], status: "complete", sessionId: id(1) }] }, saved(storage).raw);
    room = 200 + full.length; expect(() => replaceResolvedCountPlan(storage, plan(stock(9)), full)).toThrow("full");
    expect(saved(storage).raw).toBe(full); expect(storage.getItem("unanswered")).toHaveLength(200);
  });
});

describe("a plan on a full device", () => {
  /** A device with a finished plan to spare and no room beyond what it holds now. */
  function full() {
    const storage = new TestStorage(), at = countPlanKey(user, scope); let room = Infinity;
    Object.defineProperty(storage, "length", { get: () => storage.values.size }); Object.assign(storage, { key: (index: number) => [...storage.values.keys()][index] ?? null });
    const write = storage.setItem.bind(storage), used = (but?: string) => [...storage.values].reduce((sum, [name, text]) => sum + (name === but ? 0 : text.length), 0);
    storage.setItem = (key: string, value: string) => { if (used(key) + value.length > room) throw new DOMException("full", "QuotaExceededError"); write(key, value); };
    const first = plan(stock(0, 1)), done = saveCountPlan(storage, { ...first, currentIndex: 1, slices: [{ ...first.slices[0], status: "complete", sessionId: id(1) }] }, saveCountPlan(storage, first, null));
    const made = plan(stock(0, 101)), raw = replaceResolvedCountPlan(storage, made, done); storage.setItem("unanswered", "kept");
    return { storage, made, raw, fill: () => { room = used(); }, archives: () => [...storage.values.keys()].filter(key => key.startsWith(`${at}:archive:`)).length };
  }
  it("makes room for every change of a plan, not only for a new one", () => {
    const steps: ((storage: TestStorage, made: CountPlan, raw: string) => unknown)[] = [
      (storage, made, raw) => editCountPlan(storage, plan(stock(0, 102)), raw),
      (storage, made) => bindCountPlanSession(storage, user, scope, sessionFor(made))];
    for (const step of steps) {
      const { storage, made, raw, fill, archives } = full(); expect(archives()).toBe(1); fill();
      step(storage, made, raw); expect(saved(storage).raw).not.toBe(raw); expect(archives()).toBe(0); expect(storage.getItem("unanswered")).toBe("kept");
    }
  });
  it("gives up no finished plan for a refusal that isn’t about space", () => {
    const { storage, made, raw, archives } = full();
    const write = storage.setItem.bind(storage); storage.setItem = (key: string, value: string) => { if (key === countPlanKey(user, scope)) throw new Error("refused"); write(key, value); };
    expect(() => editCountPlan(storage, { ...made, slices: made.slices.map((slice, i) => i ? slice : { ...slice, reviewed: true }) }, raw)).toThrow("refused"); expect(archives()).toBe(1);
  });
});

describe("a part and its answers", () => {
  function started(count = 1) {
    const storage = new TestStorage(), made = plan(stock(0, count)); made.slices[0].reviewed = true;
    return { storage, made, raw: saveCountPlan(storage, made, null) };
  }
  it("refuses to change the plan while its start waits for an answer, and until the started count is here", () => {
    const { storage, made, raw } = started(), request = beginFor(made), unticked = { ...made, slices: [{ ...made.slices[0], reviewed: false }] };
    freezePhysicalRequest(storage, "count", request, null); retainPhysicalOutcome(storage, "count", request, "uncertain");
    expect(() => editCountPlan(storage, unticked, raw)).toThrow("count_begin_pending"); expect(saved(storage).raw).toBe(raw);
    expect(confirmPhysicalRequest(storage, "count", request, sessionFor(made)).ok).toBe(true);
    expect(() => editCountPlan(storage, unticked, raw)).toThrow("count_begin_pending");
    bindCountPlanSession(storage, user, scope, sessionFor(made)); expect(saved(storage).plan?.slices[0]).toMatchObject({ status: "active", sessionId: id(9000) });
  });
  it("opens the started count also when the part was unticked by an earlier version meanwhile", () => {
    const { storage, made, raw } = started(); saveCountPlan(storage, { ...made, slices: [{ ...made.slices[0], reviewed: false }] }, raw);
    bindCountPlanSession(storage, user, scope, sessionFor(made)); expect(saved(storage).plan?.slices[0].status).toBe("active");
  });
  it("makes the same part ready again with new keys, once, and never undoes a recorded one", () => {
    const { storage, made } = started(101), session = sessionFor(made); bindCountPlanSession(storage, user, scope, session);
    restartCountPlanSession(storage, user, scope, session, uuid); const again = saved(storage);
    expect(again.plan).toMatchObject({ currentIndex: 0, slices: [{ status: "planned", sessionId: null, reviewed: false, selector: made.slices[0].selector }, { status: "planned" }] });
    expect(again.plan?.slices[0].beginOperationKey).not.toBe(made.slices[0].beginOperationKey);
    restartCountPlanSession(storage, user, scope, session, uuid); expect(saved(storage).raw).toBe(again.raw);
    const second = sessionFor(again.plan!); bindCountPlanSession(storage, user, scope, second); completeCountPlanSession(storage, user, scope, second);
    const done = saved(storage).raw; restartCountPlanSession(storage, user, scope, second, uuid); expect(saved(storage).raw).toBe(done);
  });
  it("marks a part an earlier version set aside as recorded when its sent count turns out to be", () => {
    const { storage, made, raw } = started(101);
    const closed = saveCountPlan(storage, { ...made, currentIndex: 1, slices: [{ ...made.slices[0], status: "retired", sessionId: id(9000) }, made.slices[1]] }, raw); expect(countPlanCoverage(saved(storage).plan!).counted).toBe(0);
    completeSentCountSlice(storage, user, scope, id(1), id(9000)); expect(saved(storage).raw).toBe(closed);
    completeSentCountSlice(storage, user, scope, made.slices[0].countOperationKey, id(9000)); expect(saved(storage).plan).toMatchObject({ currentIndex: 1, slices: [{ status: "complete" }, { status: "planned" }] });
  });
  it("makes the part of a refused count ready again from the request alone, once", () => {
    const { storage, made } = started(101); bindCountPlanSession(storage, user, scope, sessionFor(made)); const key = made.slices[0].countOperationKey;
    restartSentCountSlice(storage, user, scope, id(1), id(9000), uuid); expect(saved(storage).plan?.slices[0].status).toBe("active");
    restartSentCountSlice(storage, user, scope, key, id(9000), uuid); const again = saved(storage);
    expect(again.plan).toMatchObject({ currentIndex: 0, slices: [{ status: "planned", sessionId: null, reviewed: false }, { status: "planned" }] }); expect(again.plan?.slices[0].countOperationKey).not.toBe(key);
    restartSentCountSlice(storage, user, scope, key, id(9000), uuid); expect(saved(storage).raw).toBe(again.raw);
  });
  it("lets a refused start be cleared when the plan it came from was replaced", () => {
    const { storage, made, raw } = started();
    resolveRejectedCountSlice(storage, user, scope, id(1), made.slices[0].selector, "conflict"); expect(saved(storage).raw).toBe(raw);
  });
});
