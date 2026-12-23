import { describe, expect, it } from "vitest";
import { createCountPlan } from "@/domains/custody/count-plan";
import { bottle, id, scope } from "@/domains/custody/fixtures.test-helper";
import type { ReceivingDb } from "./receiving-catalog";
import { readPhysicalStock } from "./physical-stock";
import { LIVE_BOTTLES_MISSING } from "./stock-query/stock-venue.test-helper";

const LOT = id(5), PLACE = id(30), RECEIPT = id(702);
const identity = { wine_id: bottle.wineId, package_id: id(15), producer_name: "Grower", wine_name: "Cuvée", vintage_kind: "year", vintage_year: 2021, volume_ml: 750 };
const balance = (quantity: number) => ({ owner_tenant_id: scope.tenantId, lot_id: LOT, account_id: PLACE, unit_kind: "package", quantity, posting_version: 1,
  account: { id: PLACE, owner_tenant_id: scope.tenantId, custody_location_id: PLACE, kind: "available_sealed", unit_kind: "package", active: true,
    location: { id: PLACE, tenant_id: scope.tenantId, venue_id: scope.venueId, name: "Rack", active: true } },
  lot: { id: LOT, owner_tenant_id: scope.tenantId, package_id: id(15), package_volume_ml: 750,
    disposition: { id: id(700), owner_tenant_id: scope.tenantId, receipt_line_id: id(701),
      line: { id: id(701), owner_tenant_id: scope.tenantId, venue_id: scope.venueId, received_package_id: id(15), package_volume_ml: 750,
        identity_snapshot: identity, receipt_id: RECEIPT, receipt: { id: RECEIPT, owner_tenant_id: scope.tenantId, venue_id: scope.venueId } } } } });
/** A venue with one lot at zero packages and no live bottle; `retired` says whether a retired bottle row remains, `reversed` whether the delivery was taken back. */
function client({ retired, reversed }: { retired: boolean; reversed: boolean }) {
  return { rpc: async () => ({ data: null, error: LIVE_BOTTLES_MISSING }), from: (table: string) => {
    let keyset = false; const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "range", "or", "gt", "gte", "in", "limit"]) query[method] = () => { if (method === "or" || method === "gt") keyset = true; return query; };
    query.then = (resolve: (value: unknown) => unknown) => {
      const data = keyset ? [] : table === "stock_balances" ? [balance(0)]
        : table === "physical_bottles" ? (retired ? [{ lot_id: LOT }] : [])
          : table === "pilot_receipt_history" ? (reversed ? [{ receipt_id: RECEIPT }] : []) : [];
      return Promise.resolve({ data, error: null }).then(resolve);
    };
    return query;
  } } as unknown as ReceivingDb;
}
const plan = async (options: { retired: boolean; reversed: boolean }) => {
  const stock = await readPhysicalStock(client(options), scope);
  const workspace = { ...stock, actorUserId: id(90), scope, context: { businessName: "Business", venueName: "Venue" } };
  return { stock, plan: createCountPlan(workspace, () => crypto.randomUUID(), "2026-12-11T10:00:00Z") };
};
describe("a lot counted down to zero", () => {
  it("is still a set-up delivery, so Count can take a bottle found later", async () => {
    const { stock, plan: result } = await plan({ retired: true, reversed: false });
    expect(stock.lots[0].materializedCount).toBeGreaterThan(0);
    expect(result.targets.find(target => target.kind === "lot")).toMatchObject({ disposition: "planned" });
  });
  it("stays unprepared when its bottles were never set up", async () => {
    const { stock, plan: result } = await plan({ retired: false, reversed: false });
    expect(stock.lots[0].materializedCount).toBe(0);
    expect(result.targets.find(target => target.kind === "lot")).toMatchObject({ disposition: "unsupported" });
  });
  it("stays out of Count when the delivery was taken back", async () => {
    const { stock } = await plan({ retired: true, reversed: true });
    expect(stock.lots[0].materializedCount).toBe(0);
  });
});
