import { describe, expect, it } from "vitest";
import { id, scope } from "@/domains/custody/fixtures.test-helper";
import { projectHistoricalBottle, readHistoricalBottles } from "./bottle-history-catalog";
import type { ReceivingDb } from "./receiving-catalog";

function raw(number = 100) {
  return { id: id(number), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, lot_id: id(5), wine_id: id(4),
    custody_location_id: id(8), captured_capacity_ml: 750, status: "closed", retired: true,
    lot: { id: id(5), owner_tenant_id: scope.tenantId, package_id: id(9), package_volume_ml: 750, origin_disposition_id: id(10),
      disposition: { id: id(10), owner_tenant_id: scope.tenantId, receipt_line_id: id(11),
        line: { id: id(11), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_package_id: id(9), package_volume_ml: 750,
          identity_snapshot: { wine_id: id(4), package_id: id(9), producer_name: "Synthetic Producer", wine_name: "Synthetic Syrah",
            vintage_kind: "unknown", vintage_year: null, volume_ml: 750, source_ref: "private source", cost_minor: 999 },
          receipt_id: id(12), receipt: { id: id(12), owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } } } };
}
function fixture(data: unknown, error: unknown = null, count: number | null = Array.isArray(data) ? data.length : null) {
  const calls: [string, ...unknown[]][] = [];
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order", "range", "gt"]) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error, count }).then(resolve);
  const client = { from(table: string) { calls.push(["from", table]); return query; } } as unknown as ReceivingDb;
  return { client, calls };
}
const read = (data: unknown, after: string | null = null) => readHistoricalBottles(fixture(data).client, id(90), scope, after);
describe("authenticated historical bottle catalog", () => {
  it("discovers closed/retired and same-wine distinct bottles without active-location/service or writer constraints", async () => {
    const f = fixture([raw(100), { ...raw(101), status: "sealed", retired: false }]);
    const page = await readHistoricalBottles(f.client, id(90), scope);
    expect(page.bottles.map(b => b.bottleId)).toEqual([id(100), id(101)]);
    expect(page.bottles[0]).toMatchObject({ status: "closed", retired: true, custodyLocationId: id(8) });
    expect(f.calls).toContainEqual(["from", "physical_bottles"]);
    expect(f.calls).toContainEqual(["eq", "owner_tenant_id", scope.tenantId]);
    expect(f.calls).toContainEqual(["eq", "venue_id", scope.venueId]);
    expect(f.calls).toContainEqual(["order", "id", { ascending: true }]);
    expect(f.calls).toContainEqual(["range", 0, 50]);
    const selection = String(f.calls.find(call => call[0] === "select")?.[1]);
    expect(selection).not.toMatch(/!inner|custody_locations|cost|source_ref|remaining_ml|state_version|\*/);
    expect(f.calls.find(call => call[0] === "select")?.[2]).toEqual({ count: "exact" });
    expect(f.calls.filter(call => call[0] === "eq")).toHaveLength(2);
    expect(JSON.stringify(page)).not.toMatch(/source_ref|cost_minor|identity_snapshot|receipt_id/);
    expect(page.nextAfter).toBeNull();
  });
  it("returns explicit continuation and validates its sentinel before hiding it", async () => {
    const rows = Array.from({ length: 51 }, (_, i) => raw(100 + i));
    const f = fixture(rows), page = await readHistoricalBottles(f.client, id(90), scope, id(99));
    expect(page.bottles).toHaveLength(50); expect(page.nextAfter).toBe(id(149)); expect(page.after).toBe(id(99));
    expect(f.calls).toContainEqual(["gt", "id", id(99)]);
    expect((await read([raw(150)], id(149))).nextAfter).toBeNull();
    await expect(read([...rows.slice(0, 50), { ...raw(150), owner_tenant_id: id(999) }])).rejects.toThrow();
    expect((await read(rows.slice(0, 50))).nextAfter).toBeNull();
  });
  it("refuses every broken FK, scope, wine/package/capacity and malformed lineage instead of skipping rows", () => {
    const mutations: Array<(row: ReturnType<typeof raw>) => void> = [
      r => { r.owner_tenant_id = id(999); }, r => { r.venue_id = id(999); }, r => { r.lot_id = id(999); },
      r => { r.lot.owner_tenant_id = id(999); }, r => { r.lot.origin_disposition_id = id(999); },
      r => { r.lot.disposition.owner_tenant_id = id(999); }, r => { r.lot.disposition.receipt_line_id = id(999); },
      r => { r.lot.disposition.line.owner_tenant_id = id(999); }, r => { r.lot.disposition.line.venue_id = id(999); },
      r => { r.lot.disposition.line.receipt_id = id(999); }, r => { r.lot.disposition.line.receipt.owner_tenant_id = id(999); },
      r => { r.lot.disposition.line.receipt.venue_id = id(999); }, r => { r.lot.package_id = id(999); },
      r => { r.lot.disposition.line.identity_snapshot.package_id = id(999); }, r => { r.wine_id = id(999); },
      r => { r.captured_capacity_ml = 700; }, r => { r.lot.package_volume_ml = 700; },
      r => { r.lot.disposition.line.package_volume_ml = 700; }, r => { r.lot.disposition.line.identity_snapshot.volume_ml = 700; },
      r => { r.custody_location_id = "bad"; }, r => { r.lot.disposition.line.identity_snapshot.vintage_kind = "year"; },
    ];
    for (const mutate of mutations) { const row = raw(); mutate(row); expect(() => projectHistoricalBottle(row, scope)).toThrow(); }
    for (const row of [{ ...raw(), lot: null }, { ...raw(), lot: [raw().lot] }, { ...raw(), retired: null }]) {
      expect(() => projectHistoricalBottle(row, scope)).toThrow();
    }
  });
  it("rejects malformed, oversized, repeated, unordered, backward and failed pages", async () => {
    for (const data of [null, {}, [raw(101), raw(100)], [raw(), raw()], [raw(99)],
      Array.from({ length: 52 }, (_, i) => raw(100 + i)), [raw(), { ...raw(101), lot: null }]]) {
      await expect(read(data, id(99))).rejects.toThrow();
    }
    await expect(readHistoricalBottles(fixture([], { message: "private" }).client, id(90), scope)).rejects.toThrow();
    for (const count of [null, -1, 1.5, 100]) {
      await expect(readHistoricalBottles(fixture([raw()], null, count).client, id(90), scope)).rejects.toThrow();
    }
    await expect(readHistoricalBottles(fixture(Array.from({ length: 50 }, (_, i) => raw(100 + i)), null, 100).client, id(90), scope)).rejects.toThrow();
    expect((await read([])).bottles).toEqual([]);
  });
  it("records an honest observation interval and rejects invalid inputs before querying", async () => {
    const times = [new Date("2026-10-16T23:00:00Z"), new Date("2026-10-16T23:00:01Z")];
    const result = await readHistoricalBottles(fixture([]).client, id(90), scope, null, () => times.shift()!);
    expect(result.observation).toEqual({ startedAt: "2026-10-16T23:00:00.000Z", completedAt: "2026-10-16T23:00:01.000Z", consistency: "multiquery" });
    const f = fixture([]); await expect(readHistoricalBottles(f.client, id(90), scope, "bad")).rejects.toThrow(); expect(f.calls).toEqual([]);
  });
});
