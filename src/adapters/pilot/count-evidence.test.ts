import { describe, expect, it, vi } from "vitest";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { LocatedBottle, StockLot } from "@/domains/custody/stock-read";
import { withCountEvidence } from "./count-evidence";
import { fakeEvidenceDb as fake, type Row } from "./count-evidence.test-helper";
import { readDeliveryDates, type StockReceipt } from "./physical-stock-dates";
import type { ReceivingDb } from "./receiving-catalog";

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
    const { client } = fake({ physical_bottles: [tracked(100, 1)], stock_lots: [origin(1, 201)] }, { failing: ["stock_balances"] });
    const { lots, unlistedBottles } = await withCountEvidence(client, scope, { lots: [lot(1)], bottles: [] });
    expect(lots[0].setUpBefore).toBe(true); expect(unlistedBottles).toBeNull(); log.mockRestore();
  });
  it("keeps the stock and says nothing was checked when the evidence can't be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const stock = { lots: [lot(1)], bottles: [] as LocatedBottle[] };
    expect(await withCountEvidence(fake({}, { failing: ["physical_bottles"] }).client, scope, stock)).toEqual({ lots: [{ ...lot(1), setUpBefore: null }], bottles: [], unlistedBottles: null });
    log.mockRestore();
  });
  it("reads unlisted totals past the first page, on a cursor over both ids", async () => {
    const balance = (lotN: number, accountN: number): Row => ({ owner_tenant_id: scope.tenantId, unit_kind: "package", lot_id: id(lotN), account_id: id(accountN), quantity: 1, account: null, lot: { disposition: { line: { venue_id: scope.venueId } } } });
    // Two totals of one delivery fall on either side of a page, and the lower account id comes with the later delivery.
    const { client, asked } = fake({ stock_balances: [balance(1, 905), balance(1, 906), balance(1, 907), balance(2, 901), balance(3, 902)] }, { pageLimit: 2 });
    expect((await withCountEvidence(client, scope, { lots: [], bottles: [] })).unlistedBottles).toBe(5);
    expect(asked.filter(read => read.table === "stock_balances")).toHaveLength(4);
  });
  const emptied = (count: number) => ({ lots: Array.from({ length: count }, (_, n) => lot(1000 + n)), bottles: [] as LocatedBottle[] });
  const emptiedRows = (count: number) => ({ physical_bottles: Array.from({ length: count }, (_, n) => tracked(5000 + n, 1000 + n)), stock_lots: Array.from({ length: count }, (_, n) => origin(1000 + n, 9000 + n)) });
  it("keeps what the other batches found when one batch is refused", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { client } = fake(emptiedRows(120)), refusing = { from: (table: string) => { const query = client.from(table) as unknown as Row & { in: (column: string, ids: string[]) => unknown };
      const named = query.in; query.in = (column, ids) => { if (table === "stock_lots" && ids.includes(id(1060))) query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "too long" } }).then(resolve); return named(column, ids); };
      return query; } } as unknown as ReceivingDb;
    const { lots, unlistedBottles } = await withCountEvidence(refusing, scope, emptied(120));
    expect(lots.map(row => row.setUpBefore)).toEqual(lots.map((_, n) => n < 50 || n >= 100 ? true : null)); expect(unlistedBottles).toBeNull(); log.mockRestore();
  });
  it("gives stock back within seconds when a check never answers, with what the other found, and asks for nothing more", async () => {
    vi.useFakeTimers(); const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { client, asked } = fake(emptiedRows(1), { silent: ["stock_balances"] }); const got: { answer?: Awaited<ReturnType<typeof withCountEvidence>> } = {};
      void withCountEvidence(client, scope, emptied(1)).then(value => { got.answer = value; });
      await vi.advanceTimersByTimeAsync(4_000); expect(got.answer).toBeUndefined(); await vi.advanceTimersByTimeAsync(2_000);
      expect(got.answer?.unlistedBottles).toBeNull(); expect(got.answer?.lots[0].setUpBefore).toBe(true);
      // Every request of the first batches hangs: the later batches are never asked for.
      const stuck = fake(emptiedRows(500), { silent: ["physical_bottles"] }), late: typeof got = {};
      void withCountEvidence(stuck.client, scope, emptied(500)).then(value => { late.answer = value; });
      await vi.advanceTimersByTimeAsync(6_000); expect(late.answer).toMatchObject({ unlistedBottles: null }); expect(late.answer?.lots).toHaveLength(500); expect(late.answer?.lots.every(row => row.setUpBefore === null)).toBe(true);
      const sentBy = stuck.asked.length; expect(sentBy).toBeLessThan(10); await vi.advanceTimersByTimeAsync(60_000); expect(stuck.asked).toHaveLength(sentBy); expect(asked.length).toBeGreaterThan(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); log.mockRestore(); }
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
  it("gives no date, rather than a later correction's, when only part of the way back could be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {}); let requests = 0;
    const { client } = fake({ receipts: [receipt(3, 5, 1), receipt(1, 1)] as Row[] }), failing = { from: (table: string) => { const query = client.from(table) as unknown as Row;
      if (++requests === 2) query.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "unavailable" } }).then(resolve); return query; } } as unknown as ReceivingDb;
    const dates = await readDeliveryDates(failing, scope, [receipt(2, 3), receipt(4, 6, 3)]);
    expect(requests).toBe(2); expect([dates.get(id(2)), dates.get(id(4))]).toEqual(["2026-12-03T09:00:00+00:00", undefined]); log.mockRestore();
  });
});
