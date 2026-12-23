import { describe, expect, it } from "vitest";
import type { ReceiptHistoryRow } from "@/domains/pilot/receiving/history";
import { fakePostgrest, packageId, receiptId, VENUE } from "./postgrest-fake.test-helper";
import { readReceiptCosts } from "./receipt-costs";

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
  });
});
