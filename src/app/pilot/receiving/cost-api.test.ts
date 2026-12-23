import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCostPointer, saveCostPointer, clearCostPointer, readPrivateCost, loadCostPermission } from "./cost-api";
import { upgradeCostDraft } from "@/domains/pilot/receiving/cost-contract";
const scope = { actorUserId: "10000000-0000-4000-8000-000000000001", businessId: "10000000-0000-4000-8000-000000000002", venueId: "10000000-0000-4000-8000-000000000003" };
const record = { version: 1 as const, id: "10000000-0000-4000-8000-000000000004", revision: 1, state: "draft" as const, scope,
  draft: { ...upgradeCostDraft({ version: 1, scope, query: "Wine", packageCount: "1", sourceRef: "ref", attempt: null }, "USD"), costAmount: "123.45", costCurrency: "KWD" as const }, submission: null };
beforeEach(() => { localStorage.clear(); sessionStorage.clear(); }); afterEach(() => vi.unstubAllGlobals());
describe("C8 browser cost surfaces", () => {
  it("persists only an opaque reference, rejects plaintext extras, and clears only the exact acknowledged revision", () => {
    expect(saveCostPointer(record)).toBe(true); const pointer = readCostPointer(scope); expect(pointer).toEqual({ version: 1, scope, id: record.id, revision: 1, state: "draft" });
    const raw = localStorage.getItem(localStorage.key(0)!); expect(raw).not.toMatch(/123\.45|KWD|costAmount|costMinor|costCurrency|hash|"draft":/);
    expect(clearCostPointer(scope, { ...record, revision: 2 })).toBe(false); expect(readCostPointer(scope)).not.toBeNull();
    localStorage.setItem(localStorage.key(0)!, JSON.stringify({ ...pointer, costAmount: "123.45" })); expect(() => readCostPointer(scope)).toThrow();
    localStorage.clear(); expect(saveCostPointer(record)).toBe(true); expect(clearCostPointer(scope, record)).toBe(true);
  });
  it("denies cross-account permission/read responses and never puts private values into request URLs", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ scope: { ...scope, actorUserId: record.id }, canEnterAndViewCost: true }))); vi.stubGlobal("fetch", fetcher);
    await expect(loadCostPermission(scope)).rejects.toThrow("cost_access_denied");
    fetcher.mockImplementation(async () => new Response(JSON.stringify({ scope, record: { ...record, scope: { ...scope, actorUserId: record.id } } })));
    await expect(readPrivateCost(scope, record.id)).rejects.toThrow();
    expect(JSON.stringify(fetcher.mock.calls)).not.toMatch(/123\.45|KWD/);
  });
});
