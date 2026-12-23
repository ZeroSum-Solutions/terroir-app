import { describe, expect, it } from "vitest";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { fakePostgrest, packageId, receiptId, VENUE } from "./postgrest-fake.test-helper";
import { maySeeReceiptCosts, readReceiptCosts } from "./receipt-costs";

const line = (receipt: number, wine = 1) => ({ receiptId: receiptId(receipt), packageId: packageId(wine) }) as ReceiptHistoryRow;
const cost = (n: number, receipt: number, patch = {}) => ({ id: `60000000-0000-4000-8000-${String(n).padStart(12, "0")}`, owner_tenant_id: VENUE.businessId, venue_id: VENUE.venueId,
  receipt_id: receiptId(receipt), component_kind: "product", amount_minor: "1250", currency: "EUR", basis: "per_package", normalization_status: "normalized", ...patch });
const read = (costs: Record<string, unknown>[], rows: ReceiptHistoryRow[], options = {}) => readReceiptCosts(fakePostgrest({ stock_receipt_costs: costs }, options).client, VENUE, rows);

describe("recorded receipt costs", () => {
  it("gives each plain cost its own amount and currency, digits intact", async () => {
    expect(await read([cost(1, 1), cost(2, 2, { currency: "USD", amount_minor: "9007199254740993" }), cost(3, 9)], [line(1), line(2), line(3)])).toEqual([
      { receiptId: receiptId(1), cost: { costMinor: "1250", currency: "EUR", basis: "per_package" } },
      { receiptId: receiptId(2), cost: { costMinor: "9007199254740993", currency: "USD", basis: "per_package" } }]);
  });
  it("says a cost is recorded, without an amount, when it is not one plain price for one wine", async () => {
    for (const patch of [{ component_kind: "freight" }, { basis: "document_total" }, { normalization_status: "unresolved", amount_minor: null }, { currency: "CHF" }]) {
      expect(await read([cost(1, 1, patch)], [line(1)])).toEqual([{ receiptId: receiptId(1), cost: null }]);
    }
    expect(await read([cost(1, 1)], [line(1, 1), line(1, 2)])).toEqual([{ receiptId: receiptId(1), cost: null }]);
  });
  it("reads past a shortened answer, asks nothing for an empty page and fails when it cannot read", async () => {
    expect(await read([cost(1, 1), cost(2, 2), cost(3, 3)], [line(1), line(2), line(3)], { rowCap: 1 })).toHaveLength(3);
    const idle = fakePostgrest({}); expect(await readReceiptCosts(idle.client, VENUE, [])).toEqual([]); expect(idle.calls).toEqual([]);
    await expect(read([cost(1, 1)], [line(1)], { fail: { table: "stock_receipt_costs", call: 1 } })).rejects.toThrow("receipt_costs_unavailable");
    await expect(read([cost(1, 1)], [line(1)], { fail: { table: "stock_receipt_costs", call: 1, answer: "nothing" } })).rejects.toThrow("receipt_costs_unavailable");
  });
});

describe("who may see receipt costs", () => {
  const grant = (patch = {}) => ({ tenant_id: VENUE.businessId, tenant_kind: "business", scope_kind: "venue", venue_id: VENUE.venueId, revoked_at: null, can_view_catalog: true, view_cost: true, ...patch });
  const may = (...grants: Record<string, unknown>[]) => maySeeReceiptCosts(fakePostgrest({ scope_grants: grants }).client, VENUE);
  it("needs the catalog and the cost right on one live grant that covers the venue", async () => {
    expect(await may(grant())).toBe(true); expect(await may(grant({ scope_kind: "business_all", venue_id: null }))).toBe(true);
    expect(await may()).toBe(false); expect(await may(grant({ scope_kind: "business_all", venue_id: null, can_view_catalog: false }), grant({ view_cost: false }))).toBe(false);
    for (const patch of [{ revoked_at: "2026-10-01T00:00:00Z" }, { venue_id: "20000000-0000-4000-8000-000000000099" }, { tenant_id: "10000000-0000-4000-8000-000000000099" }, { tenant_kind: "personal" }, { scope_kind: "personal", venue_id: null }]) expect(await may(grant(patch))).toBe(false);
  });
  it("fails rather than guessing when the grants can't be read", async () => {
    for (const answer of ["error", "nothing"] as const) await expect(maySeeReceiptCosts(fakePostgrest({}, { fail: { table: "scope_grants", call: 1, answer } }).client, VENUE)).rejects.toThrow("scope_grants_unavailable");
  });
});
