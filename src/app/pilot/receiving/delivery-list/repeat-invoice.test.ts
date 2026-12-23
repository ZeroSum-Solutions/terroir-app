import { describe, expect, it } from "vitest";
import { deliveryCandidate, deliveryId as id, deliveryRow } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
import type { DeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { repeatWarnings } from "./repeat-invoice";

const row = (n: number, patch: Partial<DeliveryRow> = {}) => deliveryRow({ id: id(100 + n), sourceRow: n, sourceRef: "INV-7", ...patch });
const past = (patch = {}) => ({ packageId: deliveryCandidate.packageId, sourceRef: "INV-7", reversed: false, packageCount: 6, receivedAt: "2026-12-01T10:00:00Z", ...patch });
const other = { ...deliveryCandidate, packageId: id(90) };

describe("repeat invoice warning", () => {
  it("names an earlier receipt of the same wine and invoice number, however the number was typed", () => {
    for (const sourceRef of ["INV-7", " inv 7 ", "Inv7"]) {
      expect(repeatWarnings([row(2, { sourceRef })], [], [past()])).toEqual([{ rowId: id(102), sourceRow: 2, earlier: [{ packageCount: 6, receivedAt: "2026-12-01T10:00:00Z", sourceRef: "INV-7" }], alsoRows: [] }]);
    }
  });
  it("tells invoice numbers in another script apart and names the earlier one as it was saved", () => {
    expect(repeatWarnings([row(2, { sourceRef: "\u5357-7" })], [], [past({ sourceRef: "\u5317-7" })])).toEqual([]);
    expect(repeatWarnings([row(2)], [], [past({ sourceRef: "inv 7" })])[0].earlier[0].sourceRef).toBe("inv 7");
  });
  it("stays quiet for a reversed receipt, another invoice, another wine or a row that adds nothing", () => {
    expect(repeatWarnings([row(2)], [], [past({ reversed: true }), past({ sourceRef: "INV-71" }), past({ sourceRef: "INV-8" }), past({ packageId: id(91) })])).toEqual([]);
    expect(repeatWarnings([row(2, { accepted: "0" })], [], [past()])).toEqual([]);
  });
  it("names rows of the same list that repeat a wine", () => {
    expect(repeatWarnings([row(2), row(3), row(4, { candidate: other })], [], []).map(({ sourceRow, alsoRows }) => [sourceRow, alsoRows])).toEqual([[2, [3]], [3, [2]]]);
  });
  it("falls back to the rows this list already saved when past receipts can't be read", () => {
    const saved = row(3, { status: "recorded" });
    expect(repeatWarnings([row(2)], [row(2), saved], null)).toMatchObject([{ sourceRow: 2, earlier: [], alsoRows: [3] }]);
    expect(repeatWarnings([row(2)], [row(2), saved], [])).toEqual([]);
  });
});
