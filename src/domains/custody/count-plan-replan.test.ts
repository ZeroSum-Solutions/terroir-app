import { describe, expect, it } from "vitest";
import { createCountPlan } from "./count-plan";
import { countPlanKey, readCountPlan, replaceResolvedCountPlan, saveCountPlan } from "./count-plan-recovery";
import { id, scope, TestStorage } from "./fixtures.test-helper";
import type { StockWorkspace } from "./stock-read";

const empty: StockWorkspace = { actorUserId: id(90), scope, context: { businessName: "Synthetic", venueName: "Synthetic" }, bottles: [], lots: [] };
const planAt = (minute: number) => createCountPlan(empty, () => id(1), `2026-12-15T06:${String(minute).padStart(2, "0")}:00Z`);

describe("planning a new count after the last one is done", () => {
  it("keeps one plan on the device however often a person replans", () => {
    const storage = new TestStorage(); let raw = saveCountPlan(storage, planAt(0), null);
    for (let minute = 1; minute <= 6; minute++) raw = replaceResolvedCountPlan(storage, planAt(minute), raw);
    expect(storage.length).toBe(1);
    expect(readCountPlan(storage, id(90), scope).raw).toBe(raw);
  });
  it("frees what earlier replans left behind", () => {
    const storage = new TestStorage(); const raw = saveCountPlan(storage, planAt(0), null);
    storage.setItem(`${countPlanKey(id(90), scope)}:archive:old`, raw);
    storage.setItem("terroir:other", "kept");
    replaceResolvedCountPlan(storage, planAt(1), raw);
    expect([...storage.values.keys()].sort()).toEqual([countPlanKey(id(90), scope), "terroir:other"].sort());
  });
});
