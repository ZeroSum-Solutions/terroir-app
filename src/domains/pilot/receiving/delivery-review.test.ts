import { describe, expect, it } from "vitest";
import { confirmDeliveryRow, deliveryDeltas, deliveryDraftSchema, deliveryIssues, deliveryTotals, editDeliveryRow, importDeliveryCsv, prepareDeliveryRow, recordDeliveryRow, releaseDeliveryRow, reopenDiscardedRow, zeroDeliveryRow } from "./delivery-review";
import { deliveryId, deliveryScope, deliveryRow, deliverySubmission, reviewedDelivery } from "./delivery.fixtures.test-helper";
describe("C9 complete delivery comparison", () => {
  it("balances partial/damaged arrivals and derives both deltas without stock commands", () => {
    const row = deliveryRow(); expect(deliveryIssues(row)).toEqual([]); expect(deliveryDeltas(row)).toEqual({ arrivedMinusPlanned: -1, acceptedMinusPlanned: -2 });
    expect(deliveryTotals([row, { ...row, accepted: "0", excluded: "5" }])).toEqual({ planned: 12, arrived: 10, accepted: 4, excluded: 6 });
    expect(deliveryTotals([{ ...row, planned: "" }]).planned).toBeNull();
  });
  it("rejects negative/fractional/overflow counts, inconsistent totals and missing disposition/reason/identity", () => {
    for (const patch of [{ planned: "-1" }, { arrived: "1.5" }, { accepted: "2147483648" }, { accepted: "6" }, { disposition: "none" as const }, { note: "" }, { candidate: null }, { operationKey: null }]) expect(deliveryIssues(deliveryRow(patch)).length).toBeGreaterThan(0);
    expect(() => confirmDeliveryRow(deliveryRow({ accepted: "3" }))).toThrow();
    expect(deliveryIssues(deliveryRow({ disposition: "substitution", excluded: "0", accepted: "5", candidate: null }))).toContain("Choose the wine that came.");
  });
  it("invalidates every changed review field and freezes exact accepted quantities before receipt", () => {
    const row = confirmDeliveryRow(deliveryRow());
    for (const patch of [{ accepted: "3" }, { planned: "7" }, { arrived: "6" }, { excluded: "2" }, { note: "Changed" }, { sourceRef: "Other" }, { operationKey: deliveryId(9) }, { disposition: "substitution" as const }]) expect(editDeliveryRow(row, patch).confirmedRevision).toBeNull();
    const prepared = prepareDeliveryRow(row, deliverySubmission(row)); expect(prepared.submission?.packageCount).toBe(4);
    expect(() => editDeliveryRow(prepared, { accepted: "5" })).toThrow("delivery_attempt_frozen");
    expect(() => prepareDeliveryRow(prepared, { ...deliverySubmission(row), packageCount: 5 })).toThrow("delivery_attempt_conflict");
    const receipt = { operationKey: row.operationKey!, receiptId: deliveryId(10), committedAt: "2026-10-15T00:00:00Z" };
    const recorded = recordDeliveryRow(prepared, deliverySubmission(row), receipt); expect(recordDeliveryRow(recorded, deliverySubmission(row), receipt)).toEqual(recorded);
    expect(() => recordDeliveryRow(recorded, deliverySubmission(row), { ...receipt, receiptId: deliveryId(11) })).toThrow("delivery_ack_conflict");
  });
  it("takes the wine away when a row becomes a substitution, and keeps the one chosen after that", () => {
    const row = deliveryRow(), changed = editDeliveryRow(row, { disposition: "substitution" }); expect(changed).toMatchObject({ candidate: null, operationKey: null, accepted: row.accepted });
    const chosen = editDeliveryRow(changed, { candidate: row.candidate, operationKey: deliveryId(9) });
    expect(editDeliveryRow(chosen, { disposition: "substitution", note: "Another wine came" })).toMatchObject({ candidate: row.candidate, operationKey: deliveryId(9) });
  });
  it("keeps zero accepted rows visible without a submission or receipt", () => {
    const row = confirmDeliveryRow(deliveryRow({ accepted: "0", excluded: "5" })); expect(zeroDeliveryRow(row)).toMatchObject({ status: "zero", accepted: "0", submission: null, receipt: null });
    expect(() => prepareDeliveryRow(row, { ...deliverySubmission(row), packageCount: 1 })).toThrow();
    expect(deliveryDraftSchema.safeParse({ ...reviewedDelivery(row), rows: [zeroDeliveryRow(row)] }).success).toBe(true);
  });
  it("retains duplicate labels as separate source rows and parses bounded formats without cost columns", () => {
    let key = 20; const draft = importDeliveryCsv(deliveryScope, "product,planned,arrived,accepted,excluded,disposition,note,source_ref\nSame label,6,5,4,1,damage,broken,INV-1\nSame label,2,2,0,2,excluded,rejected,INV-2", () => deliveryId(key++));
    expect(draft.rows.map(row => row.sourceRow)).toEqual([2, 3]); expect(draft.rows[0].id).not.toBe(draft.rows[1].id); expect(draft.rows.every(row => row.candidate === null)).toBe(true);
    expect(importDeliveryCsv(deliveryScope, "product,package_count,source_ref\nWine,2,INV", () => deliveryId(key++)).rows[0]).toMatchObject({ planned: "2", arrived: "", accepted: "", excluded: "" });
    for (const text of ["product,planned,cost\nWine,1,20", "product,package_count,source_ref\n" + "Wine,1,INV\n".repeat(101), "x".repeat(65537)]) expect(() => importDeliveryCsv(deliveryScope, text, () => deliveryId(key++))).toThrow();
  });
  it("releases only a prepared row to explicit review, keeping its operation key and clearing confirmation", () => {
    const row = confirmDeliveryRow(deliveryRow()), prepared = prepareDeliveryRow(row, deliverySubmission(row));
    const released = releaseDeliveryRow(prepared);
    expect(released).toMatchObject({ status: "review", submission: null, confirmedRevision: null, operationKey: row.operationKey, revision: row.revision + 1 });
    expect(() => prepareDeliveryRow(released, deliverySubmission(row))).toThrow("delivery_review_incomplete");
    expect(() => releaseDeliveryRow(row)).toThrow("delivery_release_unavailable");
    const receipt = { operationKey: row.operationKey!, receiptId: deliveryId(10), committedAt: "2026-10-15T00:00:00Z" };
    expect(() => releaseDeliveryRow(recordDeliveryRow(prepared, deliverySubmission(row), receipt))).toThrow("delivery_release_unavailable");
  });
  it("asks for a new confirmation after a cost was discarded, except where nothing was accepted or all is done", () => {
    const row = confirmDeliveryRow(deliveryRow()), sent = prepareDeliveryRow(row, deliverySubmission(row));
    expect(reopenDiscardedRow(row)).toMatchObject({ status: "review", confirmedRevision: null, revision: row.revision + 1 });
    expect(reopenDiscardedRow(sent)).toEqual(releaseDeliveryRow(sent)); expect(reopenDiscardedRow(reopenDiscardedRow(row))).toEqual(reopenDiscardedRow(row));
    const none = confirmDeliveryRow(deliveryRow({ accepted: "0", excluded: "5" })); expect(reopenDiscardedRow(none)).toBe(none); expect(reopenDiscardedRow(zeroDeliveryRow(none))).toEqual(zeroDeliveryRow(none));
  });
});
