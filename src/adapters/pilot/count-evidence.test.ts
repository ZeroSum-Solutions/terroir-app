import { describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LocatedBottle, StockLot } from "@/domains/custody/stock-read";
import { withCountEvidence } from "./count-evidence";
import { readDeliveryDates, type StockReceipt } from "./physical-stock-dates";
import type { ReceivingDb } from "./receiving-catalog";

type Row = Record<string, unknown>;
type Call = [string, ...unknown[]];
/** Answers the filters these readers send, over plain rows. */
function fake(tables: Record<string, Row[]>, failing: string[] = []) {
  const asked: { table: string; calls: Call[] }[] = [];
  const client = { from(table: string) {
    const calls: Call[] = []; asked.push({ table, calls });
    const query: Row = {};
    for (const method of ["select", "eq", "in", "is", "or", "not", "gt", "lt", "order", "range"]) query[method] = (...args: unknown[]) => { calls.push([method, ...args]); return query; };
    query.then = (resolve: (value: unknown) => unknown) => {
      if (failing.includes(table)) return Promise.resolve({ data: null, count: null, error: { message: "refused" } }).then(resolve);
      const rows = (tables[table] ?? []).filter(row => calls.every(([method, column, value, list]) => {
        // A second page is asked for with a cursor over both ids; these tables fit in one.
        if (method === "or") return false;
        const at = String(column).split(".").reduce<unknown>((value, key) => (value as Row)?.[key], row) as string;
        if (method === "is") return at === value;
        if (method === "eq") return at === value;
        if (method === "in") return (value as unknown[]).includes(at);
        if (method === "gt") return at > (value as string);
        if (method === "lt") return at < (value as string);
        return method !== "not" || !String(list).slice(1, -1).split(",").includes(at);
      }));
      const head = (calls.find(call => call[0] === "select")?.[2] as { head?: boolean } | undefined)?.head;
      return Promise.resolve(head ? { data: null, count: rows.length, error: null } : { data: rows, error: null }).then(resolve);
    };
    return query;
  } } as unknown as ReceivingDb;
  return { client, asked };
}
const owner = { owner_tenant_id: scope.tenantId, venue_id: scope.venueId };
const identity = { wineId: bottle.wineId, packageId: id(16), producerName: "Grower", wineName: "Wine", vintageKind: "unknown" as const, vintageYear: null, volumeMl: 750 };
const lot = (n: number, change: Partial<StockLot> = {}): StockLot => ({ lotId: id(n), tenantId: scope.tenantId, venueId: scope.venueId, custodyLocationId: id(15),
  locationLabel: "Shelf", packageCount: 0, packageVolumeMl: 750, materializedCount: 0, identity, ...change });
const tracked = (n: number, lotN: number, change: Row = {}): Row => ({ id: id(n), ...owner, lot_id: id(lotN), retired: true, status: "sealed", custody_location_id: id(15), ...change });
const origin = (lotN: number, receiptN: number): Row => ({ id: id(lotN), owner_tenant_id: scope.tenantId, disposition: { line: { venue_id: scope.venueId, receipt_id: id(receiptN) } } });

describe("what a count needs beyond live stock", () => {
  it("keeps a delivery counted down to zero countable, but not one that was never set up or was taken back", async () => {
    const { client } = fake({
      physical_bottles: [tracked(100, 1), tracked(101, 3)],
      stock_lots: [origin(1, 201), origin(3, 203)],
      stock_movements: [{ id: id(300), ...owner, receipt_id: id(203), kind: "reverse" }, { id: id(301), ...owner, receipt_id: id(201), kind: "receive" }],
    });
    const { lots, unlistedBottles } = await withCountEvidence(client, scope, { lots: [lot(1), lot(2), lot(3)], bottles: [] });
    expect(lots.map(row => row.setUpBefore)).toEqual([true, undefined, undefined]);
    expect(lots[0].materializedCount).toBe(0);
    expect(unlistedBottles).toBe(0);
  });
  it("asks only about deliveries that hold nothing anywhere", async () => {
    const { client, asked } = fake({ physical_bottles: [tracked(100, 1)] });
    const stock = { lots: [lot(1), lot(1, { custodyLocationId: id(17), packageCount: 2, materializedCount: 2 })], bottles: [] };
    expect((await withCountEvidence(client, scope, stock)).lots).toEqual(stock.lots);
    expect(asked.filter(read => read.calls.some(call => call[0] === "eq" && call[1] === "retired" && call[2] === true))).toEqual([]);
  });
  it("counts live bottles at a place the stock read left out", async () => {
    const live = { retired: false };
    const { client } = fake({ physical_bottles: [tracked(100, 1, live), tracked(101, 1, { ...live, custody_location_id: id(40) }),
      tracked(102, 1, { ...live, status: "open", custody_location_id: id(40) }), tracked(103, 1, { ...live, status: "closed", custody_location_id: id(40) })] });
    expect((await withCountEvidence(client, scope, { lots: [lot(1, { packageCount: 1, materializedCount: 1 })], bottles: [] })).unlistedBottles).toBe(2);
  });
  it("counts each unlisted bottle once however many places the stock read has", async () => {
    const places = Array.from({ length: 120 }, (_, n) => id(1000 + n * 2));
    const lots = places.map(custodyLocationId => lot(1, { custodyLocationId, packageCount: 1, materializedCount: 120 }));
    const at = [999, 1001, 1099, 1101, 1199, 1237, 1239, 1000, 1098, 1238];
    const { client } = fake({ physical_bottles: at.map((place, n) => tracked(100 + n, 1, { retired: false, custody_location_id: id(place) })) });
    expect((await withCountEvidence(client, scope, { lots, bottles: [] })).unlistedBottles).toBe(7);
  });
  it("counts bottles never set up whose place or account was switched off, once, and no set-up delivery twice", async () => {
    const balance = (lotN: number, quantity: number, change: Row = {}): Row => ({ owner_tenant_id: scope.tenantId, unit_kind: "package", lot_id: id(lotN), account_id: id(900 + lotN), quantity, account: null,
      lot: { disposition: { line: { venue_id: scope.venueId } } }, ...change });
    const { client, asked } = fake({ physical_bottles: [tracked(100, 2, { retired: false, custody_location_id: id(40) })],
      stock_balances: [balance(1, 4), balance(2, 1), balance(3, 6, { account: { id: id(903) } }), balance(4, 0), balance(5, 7, { lot: { disposition: { line: { venue_id: id(77) } } } })] });
    expect((await withCountEvidence(client, scope, { lots: [lot(3, { packageCount: 6 })], bottles: [] })).unlistedBottles).toBe(4 + 1);
    // The read rules hide what was switched off, so asking for inactive rows would always find none.
    expect(asked.flatMap(read => read.calls).filter(call => String(call[1]).includes("active"))).toEqual([]);
  });
  it("says nothing was checked when a total comes back with an account the read could see", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const row = { owner_tenant_id: scope.tenantId, lot_id: id(1), account_id: id(901), quantity: 2, account: { id: id(901) }, lot: { disposition: { line: { venue_id: scope.venueId } } } };
    const { client } = fake({}); const ignoring = { from: (table: string) => { const query = client.from(table) as unknown as Row;
      if (table === "stock_balances") query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: [row], error: null }).then(resolve); return query; } } as unknown as ReceivingDb;
    expect((await withCountEvidence(ignoring, scope, { lots: [lot(1)], bottles: [] })).unlistedBottles).toBeNull(); log.mockRestore();
  });
  it("keeps an emptied delivery countable when only the check for unlisted bottles fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fake({ physical_bottles: [tracked(100, 1)], stock_lots: [origin(1, 201)] }, ["stock_balances"]);
    const { lots, unlistedBottles } = await withCountEvidence(client, scope, { lots: [lot(1)], bottles: [] });
    expect(lots[0].setUpBefore).toBe(true); expect(unlistedBottles).toBeNull(); log.mockRestore();
  });
  it("keeps the stock and says nothing was checked when the evidence can't be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stock = { lots: [lot(1)], bottles: [] as LocatedBottle[] };
    expect(await withCountEvidence(fake({}, ["physical_bottles"]).client, scope, stock)).toEqual({ ...stock, unlistedBottles: null });
    log.mockRestore();
  });
});

describe("delivery dates", () => {
  const receipt = (n: number, day: number, corrects: number | null = null): StockReceipt => ({ id: id(n), ...owner, received_at: `2026-12-0${day}T09:00:00+00:00`, corrects_receipt_id: corrects === null ? null : id(corrects) });
  it("dates a corrected delivery from its first receipt, through every correction", async () => {
    const { client } = fake({ receipts: [receipt(1, 1), receipt(3, 5, 1)] as Row[] });
    const dates = await readDeliveryDates(client, scope, [receipt(2, 3), receipt(4, 6, 3)]);
    expect([dates.get(id(2)), dates.get(id(4))]).toEqual(["2026-12-03T09:00:00+00:00", "2026-12-01T09:00:00+00:00"]);
  });
  it("reads nothing more when no receipt is a correction", async () => {
    const { client, asked } = fake({});
    await readDeliveryDates(client, scope, [receipt(1, 1), receipt(2, 3)]);
    expect(asked).toEqual([]);
  });
  it("gives no date when the first receipt can't be found or the corrections go in a circle", async () => {
    const { client } = fake({ receipts: [receipt(5, 1, 4)] as Row[] });
    const dates = await readDeliveryDates(client, scope, [receipt(3, 5, 1), receipt(4, 6, 5)]);
    expect([...dates.values()]).toEqual([undefined, undefined]);
  });
});
