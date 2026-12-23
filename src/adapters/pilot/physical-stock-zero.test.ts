import { describe, expect, it } from "vitest";
import { createCountPlan } from "@/domains/custody/count-plan";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { ReceivingDb } from "./receiving-catalog";
import { readPhysicalStock } from "./physical-stock";
import { LIVE_BOTTLES_MISSING } from "./stock-query/stock-venue.test-helper";

const LOT = id(5), PLACE = id(30), RECEIPT = id(702);
const identity = { wine_id: bottle.wineId, package_id: id(15), producer_name: "Grower", wine_name: "Cuvée", vintage_kind: "year", vintage_year: 2021, volume_ml: 750 };
const balance = (quantity: number, { lot = LOT, receipt = RECEIPT, kind = "available_sealed", account = PLACE }: { lot?: string; receipt?: string; kind?: string; account?: string } = {}) => ({
  owner_tenant_id: scope.tenantId, lot_id: lot, account_id: account, unit_kind: "package", quantity, posting_version: 1,
  account: { id: account, owner_tenant_id: scope.tenantId, custody_location_id: PLACE, kind, unit_kind: "package", active: true,
    location: { id: PLACE, tenant_id: scope.tenantId, venue_id: scope.venueId, name: "Rack", active: true } },
  lot: { id: lot, owner_tenant_id: scope.tenantId, package_id: id(15), package_volume_ml: 750,
    disposition: { id: id(700), owner_tenant_id: scope.tenantId, receipt_line_id: id(701),
      line: { id: id(701), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_package_id: id(15), package_volume_ml: 750,
        identity_snapshot: identity, receipt_id: receipt, receipt: { id: receipt, owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } } } });
type Row = Record<string, unknown>;
type Tables = { balances: Row[]; bottles: Row[]; history: Row[]; fail?: string };
const CAP = 1000;
/** A client that answers like the hosted one: it applies eq, in, gt, order and range, and cuts every answer at the row cap. */
function client(tables: Tables, asked: { table: string; ids: number }[] = []) {
  return { rpc: async () => ({ data: null, error: LIVE_BOTTLES_MISSING }), from: (table: string) => {
    const filters: [string, string, unknown][] = []; let order: string | undefined, from = 0, to = CAP - 1, keyset = false;
    const query: Record<string, unknown> = {
      select: () => query, limit: () => query,
      eq: (column: string, value: unknown) => { filters.push(["eq", column, value]); return query; },
      in: (column: string, values: unknown[]) => { filters.push(["in", column, values]); return query; },
      gt: (column: string, value: unknown) => { filters.push(["gt", column, value]); return query; },
      gte: () => query, or: () => { keyset = true; return query; },
      order: (column: string) => { order ??= column; return query; },
      range: (a: number, b: number) => { from = a; to = b; return query; },
    };
    query.then = (resolve: (value: unknown) => unknown) => {
      const source = table === "stock_balances" ? tables.balances : table === "physical_bottles" ? tables.bottles : table === "pilot_receipt_history" ? tables.history : [];
      if (table !== "stock_balances") asked.push({ table, ids: filters.filter(f => f[0] === "in").reduce((n, f) => n + (f[2] as unknown[]).length, 0) });
      if (tables.fail === table) return Promise.resolve({ data: null, error: { message: "down" } }).then(resolve);
      let rows = source.filter(row => filters.every(([kind, column, value]) => column.includes(".") || (kind === "eq" ? row[column] === value
        : kind === "in" ? (value as unknown[]).includes(row[column]) : String(row[column]) > String(value))));
      if (table === "stock_balances" && keyset) rows = [];
      if (order) rows = [...rows].sort((x, y) => String(x[order!]).localeCompare(String(y[order!])));
      return Promise.resolve({ data: rows.slice(from, Math.min(to, from + CAP - 1) + 1), error: null }).then(resolve);
    };
    return query;
  } } as unknown as ReceivingDb;
}
const tenant = { owner_tenant_id: scope.tenantId, venue_id: scope.venueId };
const first = (lot = LOT) => ({ ...tenant, lot_id: lot, lot_ordinal: 1 });
const taken = (receipt = RECEIPT, line = 0) => ({ ...tenant, receipt_id: receipt, package_id: id(10_000 + line), reversed: true });
const tables = (over: Partial<Tables> = {}): Tables => ({ balances: [balance(0)], bottles: [], history: [], ...over });
const plan = async (given: Tables, asked?: { table: string; ids: number }[]) => {
  const stock = await readPhysicalStock(client(given, asked), scope);
  const workspace = { ...stock, actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" } };
  return { stock, plan: createCountPlan(workspace, () => crypto.randomUUID(), "2026-12-11T10:00:00Z") };
};
const otherTenant = { owner_tenant_id: id(99) }, otherVenue = { venue_id: id(98) };
describe("a lot counted down to zero", () => {
  it("is still a set-up delivery, so Count can take a bottle found later", async () => {
    const { stock, plan: result } = await plan(tables({ bottles: [first()] }));
    expect(stock.lots[0].materializedCount).toBeGreaterThan(0);
    expect(result.targets.find(target => target.kind === "lot")).toMatchObject({ disposition: "planned" });
  });
  it("stays unprepared when its bottles were never set up", async () => {
    const { stock, plan: result } = await plan(tables());
    expect(stock.lots[0].materializedCount).toBe(0);
    expect(result.targets.find(target => target.kind === "lot")).toMatchObject({ disposition: "unsupported" });
  });
  it("stays out of Count when the delivery was taken back", async () => {
    const { stock } = await plan(tables({ bottles: [first()], history: [taken()] }));
    expect(stock.lots[0].materializedCount).toBe(0);
  });
  it("is still set up when its opened bottles already have a balance row at zero", async () => {
    const { stock } = await plan(tables({ balances: [balance(0), balance(0, { kind: "opened_packages", account: id(31) })], bottles: [first()] }));
    expect(stock.lots.map(lot => lot.materializedCount)).toEqual([1]);
  });
  it("counts only this venue's first bottle, and only a delivery taken back here", async () => {
    const notFirst = await plan(tables({ bottles: [{ ...first(), lot_ordinal: 2 }, { ...first(), ...otherTenant }, { ...first(), ...otherVenue }] }));
    expect(notFirst.stock.lots[0].materializedCount).toBe(0);
    const elsewhere = await plan(tables({ bottles: [first()], history: [{ ...taken(), ...otherTenant }, { ...taken(), ...otherVenue }, { ...taken(), reversed: false }] }));
    expect(elsewhere.stock.lots[0].materializedCount).toBeGreaterThan(0);
  });
  it("asks about 100 lots at a time", async () => {
    const lots = Array.from({ length: 230 }, (_, i) => id(2000 + i)), asked: { table: string; ids: number }[] = [];
    const { stock } = await plan(tables({ balances: lots.map((lot, i) => balance(0, { lot, receipt: id(3000 + i) })), bottles: lots.map(lot => first(lot)) }), asked);
    expect(stock.lots.every(lot => lot.materializedCount === 1)).toBe(true);
    expect(asked.filter(call => call.table === "physical_bottles").map(call => call.ids)).toEqual([100, 100, 30, 100, 100, 30]); // stock is read twice, and each read asks in chunks
  });
  it("sees every taken-back delivery when their lines outnumber the hosted row cap", async () => {
    const lots = Array.from({ length: 120 }, (_, i) => id(2000 + i)), receipts = lots.map((_, i) => id(3000 + i));
    const history = receipts.flatMap(receipt => Array.from({ length: 11 }, (_, line) => taken(receipt, line)));
    const { stock } = await plan(tables({ balances: lots.map((lot, i) => balance(0, { lot, receipt: receipts[i] })), bottles: lots.map(lot => first(lot)), history }));
    expect(history.length).toBeGreaterThan(CAP);
    expect(stock.lots.map(lot => lot.materializedCount)).toEqual(lots.map(() => 0));
  });
  it("reports stock unavailable when the history cannot be read, rather than guessing", async () => {
    await expect(plan(tables({ bottles: [first()], fail: "pilot_receipt_history" }))).rejects.toThrow();
    await expect(plan(tables({ fail: "physical_bottles" }))).rejects.toThrow();
  });
});
