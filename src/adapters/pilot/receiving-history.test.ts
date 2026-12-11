import { describe, expect, it } from "vitest";
import { readReceiptHistory } from "./receiving-history";
import { fakeSupabase, SCOPE, RECEIPT, PACKAGE } from "./test-doubles";
const row = { receipt_id: RECEIPT, owner_tenant_id: SCOPE.businessId, venue_id: SCOPE.venueId, source_ref: "INV", received_at: "2026-10-11T00:00:00Z",
  corrects_receipt_id: null, package_id: PACKAGE, package_count: 6, package_volume_ml: 750, identity_snapshot: { producer_name: "P", wine_name: "W", vintage_kind: "year", vintage_year: 2021,
    cost_minor: "100000", private_payload: "not exposed" }, reversed: false, reversed_at: null, correction_event_id: null, cost_minor: "100000" };
describe("cost-free authorized receipt history projection", () => {
  it("selects only public receipt columns and strips unknown snapshot/cost fields", async () => {
    const { client, calls } = fakeSupabase({ relations: { pilot_receipt_history: { data: [row], error: null } } });
    const result = await readReceiptHistory(client, SCOPE); expect(JSON.stringify(result)).not.toContain("cost"); expect(JSON.stringify(result)).not.toContain("private");
    expect(calls.eq).toEqual([["owner_tenant_id", SCOPE.businessId], ["venue_id", SCOPE.venueId], ["owner_tenant_id", SCOPE.businessId], ["venue_id", SCOPE.venueId]]);
    expect(calls.select[0]).not.toContain("cost"); expect(result[0].packageCount).toBe(6);
  });
  it("continues past a short page, advancing by rows received, so a hosted row cap below 1000 cannot truncate history", async () => {
    const page = (from: number) => ({ data: Array.from({ length: 3 }, (_, index) => ({ ...row, package_id: `40000000-0000-0000-0000-${String(from + index).padStart(12, "0")}` })), error: null });
    const { client, calls } = fakeSupabase({ sequences: { pilot_receipt_history: [page(1), page(4), { data: [], error: null }] } });
    expect(await readReceiptHistory(client, SCOPE)).toHaveLength(6);
    expect(calls.range).toEqual([[0, 999], [3, 1002], [6, 1005]]);
  });
  it("still refuses more than 5000 rows and a duplicate across pages", async () => {
    const full = (from: number) => ({ data: Array.from({ length: 1000 }, (_, index) => ({ ...row, package_id: `40000000-0000-0000-0000-${String(from + index).padStart(12, "0")}` })), error: null });
    const sequence = [0, 1, 2, 3, 4, 5].map(n => full(n * 1000 + 1));
    await expect(readReceiptHistory(fakeSupabase({ sequences: { pilot_receipt_history: sequence } }).client, SCOPE)).rejects.toThrow("receipt_history_limit");
    const one = { data: [row], error: null };
    await expect(readReceiptHistory(fakeSupabase({ sequences: { pilot_receipt_history: [one, one, { data: [], error: null }] } }).client, SCOPE)).rejects.toThrow();
  });
  it("fails closed on foreign/duplicate/malformed history", async () => {
    for (const rows of [[{ ...row, venue_id: "20000000-0000-0000-0000-000000000099" }], [row, row], [{ ...row, package_count: 1.5 }]]) {
      const { client } = fakeSupabase({ relations: { pilot_receipt_history: { data: rows, error: null } } });
      await expect(readReceiptHistory(client, SCOPE)).rejects.toThrow();
    }
  });
});
