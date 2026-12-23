import { describe, expect, it } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { StockLot } from "@/domains/custody/stock-read";
import { markCountedToZero } from "./counted-to-zero";
import type { ReceivingDb } from "./receiving-catalog";

const lot = (n: number, packageCount: number, materializedCount: number): StockLot => ({ lotId: id(n), tenantId: scope.tenantId, venueId: scope.venueId,
  custodyLocationId: id(500), locationLabel: "Bar", packageCount, packageVolumeMl: 750, materializedCount,
  identity: { wineId: bottle.wineId, packageId: id(15), producerName: "Grower", wineName: "Wine", vintageKind: "year", vintageYear: 2020, volumeMl: 750 } });
const row = (n: number, reversals: number, venueId = scope.venueId) => ({ id: id(n), bottles: [{ id: id(9000) }],
  disposition: { line: { receipt: { venue_id: venueId, reversals: Array.from({ length: reversals }, () => ({ id: id(9001) })) } } } });
/** Answers with the rows whose id was asked for, as the inner joins leave them. */
function db(rows: ReturnType<typeof row>[], error: unknown = null) {
  const asked: string[][] = [], filters: unknown[][] = [];
  const client = { from: (table: string) => {
    expect(table).toBe("stock_lots");
    let ids: string[] = [];
    const query: Record<string, unknown> = { in: (_: string, values: string[]) => { ids = values; asked.push(values); return query; } };
    for (const method of ["select", "eq", "limit"]) query[method] = (...args: unknown[]) => { filters.push([method, ...args]); return query; };
    query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: error ? null : rows.filter(value => ids.includes(value.id)), error }).then(resolve);
    return query;
  } } as unknown as ReceivingDb;
  return { client, asked, filters };
}

describe("markCountedToZero", () => {
  it("marks a lot counted to zero, but not one never set up, taken back out, finished or in stock", async () => {
    const { client, asked, filters } = db([row(1, 0), row(3, 1)]);
    const lots = [lot(1, 0, 0), lot(2, 0, 0), lot(3, 0, 0), lot(4, 0, 2), lot(5, 3, 0)];
    const marked = await markCountedToZero(client, scope, lots);
    expect(marked.filter(value => value.countedToZero).map(value => value.lotId)).toEqual([id(1)]);
    expect(marked.map(value => ({ ...value, countedToZero: undefined }))).toEqual(lots.map(value => ({ ...value, countedToZero: undefined })));
    expect(asked).toEqual([[1, 2, 3].map(id)]);
    expect(filters).toContainEqual(["eq", "owner_tenant_id", scope.tenantId]);
    expect(filters).toContainEqual(["eq", "disposition.line.receipt.venue_id", scope.venueId]);
    expect(filters).toContainEqual(["eq", "disposition.line.receipt.reversals.kind", "reverse"]);
  });
  it("marks only the empty place of a delivery held in two, and asks for it once", async () => {
    const { client, asked } = db([row(1, 0)]);
    const marked = await markCountedToZero(client, scope, [lot(1, 0, 0), { ...lot(1, 8, 8), custodyLocationId: id(501) }, { ...lot(1, 0, 0), custodyLocationId: id(502) }]);
    expect(marked.map(value => value.countedToZero ?? false)).toEqual([true, false, true]);
    expect(asked).toEqual([[id(1)]]);
  });
  it("asks nothing when no lot is empty, and at most a hundred lots at a time", async () => {
    const none = db([]), lots = [lot(4, 0, 2), lot(5, 3, 3)];
    expect(await markCountedToZero(none.client, scope, lots)).toBe(lots);
    expect(none.asked).toEqual([]);
    const many = db([]);
    await markCountedToZero(many.client, scope, Array.from({ length: 250 }, (_, n) => lot(1000 + n, 0, 0)));
    expect(many.asked.map(ids => ids.length)).toEqual([100, 100, 50]);
  });
  it("fails the read instead of leaving a line out, and refuses another venue's row", async () => {
    await expect(markCountedToZero(db([], { message: "down" }).client, scope, [lot(1, 0, 0)])).rejects.toThrow("stock_read_unavailable");
    await expect(markCountedToZero(db([row(1, 0, id(99))]).client, scope, [lot(1, 0, 0)])).rejects.toThrow("stock_scope_mismatch");
  });
});
