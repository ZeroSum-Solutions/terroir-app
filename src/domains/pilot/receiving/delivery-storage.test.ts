import { beforeEach, describe, expect, it } from "vitest";
import { adoptLegacyPending, readDeliveryDraft, readDeliveryDraftSnapshot, safeDeliverySubmission, saveDeliveryDraft, saveDeliveryDraftAgainst } from "./delivery-storage";
import { deliveryDraftSchema, editDeliveryRow, emptyDelivery, prepareDeliveryRow, recordDeliveryRow, rechooseDeliveryRow, releaseDeliveryRow } from "./delivery-review";
import { scopeStorageKey } from "./review-draft";
import { deliveryCandidate, deliveryId, deliveryScope, reviewedDelivery, deliverySubmission } from "./delivery.fixtures.test-helper";
beforeEach(() => localStorage.clear());
describe("C9 retained version/scope/request integrity", () => {
  it("retains edits, selected row, reason and exact package across reload, and refuses foreign/corrupt versions", () => {
    const draft = reviewedDelivery(); expect(saveDeliveryDraft(draft)).toBe(true); expect(readDeliveryDraft(deliveryScope, () => deliveryId(99))).toEqual(draft);
    const key = scopeStorageKey(deliveryScope, "delivery"); localStorage.setItem(key, JSON.stringify({ ...draft, version: 999 })); expect(() => readDeliveryDraft(deliveryScope, () => deliveryId(99))).toThrow(); expect(saveDeliveryDraft(draft)).toBe(false);
    localStorage.setItem(key, JSON.stringify({ ...draft, scope: { ...deliveryScope, actorUserId: deliveryId(98) } })); expect(() => readDeliveryDraft(deliveryScope, () => deliveryId(99))).toThrow();
  });
  it("admits only the exact release of a prepared row, never an altered or edited regression", () => {
    const draft = reviewedDelivery(), prepared = { ...draft, rows: [prepareDeliveryRow(draft.rows[0], deliverySubmission(draft.rows[0]))] };
    expect(saveDeliveryDraft(prepared)).toBe(true);
    const basis = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99)), released = releaseDeliveryRow(prepared.rows[0]);
    expect(saveDeliveryDraftAgainst(basis, { ...prepared, rows: [{ ...released, accepted: "1" }] })).toBeNull();
    expect(saveDeliveryDraftAgainst(basis, { ...prepared, rows: [{ ...released, revision: released.revision + 1 }] })).toBeNull();
    expect(saveDeliveryDraftAgainst(basis, { ...prepared, rows: [released] })).not.toBeNull();
    expect(readDeliveryDraft(deliveryScope, () => deliveryId(99)).rows[0]).toEqual(released);
  });
  it("admits a release that also takes the wine and key away in the same write, and nothing in between", () => {
    const draft = reviewedDelivery(), prepared = { ...draft, rows: [prepareDeliveryRow(draft.rows[0], deliverySubmission(draft.rows[0]))] };
    expect(saveDeliveryDraft(prepared)).toBe(true);
    const basis = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99)), open = rechooseDeliveryRow(prepared.rows[0]);
    expect(open).toMatchObject({ status: "review", candidate: null, operationKey: null, submission: null, confirmedRevision: null, accepted: "4", sourceRef: "Invoice" });
    for (const altered of [{ accepted: "3", excluded: "2" }, { candidate: deliveryCandidate }, { operationKey: deliveryId(98) }, { revision: open.revision + 1 }]) expect(saveDeliveryDraftAgainst(basis, { ...prepared, rows: [{ ...open, ...altered }] })).toBeNull();
    expect(saveDeliveryDraftAgainst(basis, { ...prepared, rows: [open] })).not.toBeNull();
  });
  it("gives a request that comes back to the row that was opened again, under its old key, and never as a second row", () => {
    const pending = { candidate: deliveryCandidate, submission: deliverySubmission() };
    const first = reviewedDelivery({ ...reviewedDelivery().rows[0], id: pending.submission.operationKey }), sent = { ...first, rows: [prepareDeliveryRow(first.rows[0], pending.submission)] };
    const open = rechooseDeliveryRow(sent.rows[0]), at = (row: typeof open) => adoptLegacyPending({ ...sent, activeRowId: null, rows: [row] }, pending);
    expect(at(open)).toMatchObject({ activeRowId: open.id, rows: [{ status: "prepared", operationKey: pending.submission.operationKey, submission: pending.submission, planned: "6", arrived: "5", accepted: "4", excluded: "1", note: open.note }] });
    const other = editDeliveryRow(open, { candidate: { ...deliveryCandidate, packageId: deliveryId(97), wineName: "Another wine" }, operationKey: deliveryId(98), product: "Another wine", accepted: "3" });
    expect(at(other).rows).toHaveLength(1); expect(at(other).rows[0]).toMatchObject({ status: "prepared", product: "Same label", candidate: deliveryCandidate, accepted: "4", submission: pending.submission });
    expect(at(editDeliveryRow(open, { arrived: "9" })).rows).toMatchObject([{ status: "legacy_pending", arrived: "9", accepted: "4", submission: pending.submission }]);
  });
  it("prevents stale tabs from replacing prepared quantities or acknowledged rows", () => {
    const draft = reviewedDelivery(), submission = deliverySubmission(draft.rows[0]); const prepared = { ...draft, rows: [prepareDeliveryRow(draft.rows[0], submission)] };
    expect(saveDeliveryDraft(prepared)).toBe(true);
    const basis = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    expect(saveDeliveryDraftAgainst(basis, draft)).toBeNull();
    const revised = reviewedDelivery(editDeliveryRow(draft.rows[0], { arrived: "6", accepted: "5" }));
    const revisedPrepared = { ...revised, rows: [prepareDeliveryRow(revised.rows[0], deliverySubmission(revised.rows[0]))] };
    expect(deliveryDraftSchema.safeParse(revisedPrepared).success).toBe(true);
    expect(saveDeliveryDraftAgainst(basis, revisedPrepared)).toBeNull();
    expect(readDeliveryDraft(deliveryScope, () => deliveryId(99))).toEqual(prepared);
    const recorded = { ...prepared, activeRowId: null, rows: [recordDeliveryRow(prepared.rows[0], submission, { operationKey: submission.operationKey, receiptId: deliveryId(20), committedAt: "2026-10-15T00:00:00Z" })] };
    expect(saveDeliveryDraftAgainst(basis, recorded)).not.toBeNull();
    const acknowledged = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    expect(saveDeliveryDraftAgainst(acknowledged, prepared)).toBeNull(); expect(saveDeliveryDraftAgainst(acknowledged, { ...recorded, rows: [] })).toBeNull();
  });
  it("rejects stale unsubmitted edits, row selection and explicit reset without replacing a newer tab", () => {
    const draft = reviewedDelivery(); expect(saveDeliveryDraft(draft)).toBe(true);
    const first = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    const stale = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    const newer = { ...draft, rows: [editDeliveryRow(draft.rows[0], { note: "Newer retained delivery observation" })] };
    expect(saveDeliveryDraftAgainst(first, newer)).not.toBeNull();
    const retained = localStorage.getItem(scopeStorageKey(deliveryScope, "delivery"));
    expect(saveDeliveryDraftAgainst(stale, { ...draft, activeRowId: null })).toBeNull();
    expect(saveDeliveryDraftAgainst(stale, { ...draft, rows: [editDeliveryRow(draft.rows[0], { planned: "99" })] })).toBeNull();
    expect(saveDeliveryDraftAgainst(stale, emptyDelivery(deliveryScope), undefined, true)).toBeNull();
    expect(saveDeliveryDraft(draft)).toBe(false);
    expect(localStorage.getItem(scopeStorageKey(deliveryScope, "delivery"))).toBe(retained);
  });
  it("requires the original minted storage/partition basis, including a draft created after an absent read", () => {
    const absent = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    const draft = reviewedDelivery(); expect(saveDeliveryDraft(draft)).toBe(true);
    expect(saveDeliveryDraftAgainst(absent, draft)).toBeNull();
    const current = readDeliveryDraftSnapshot(deliveryScope, () => deliveryId(99));
    expect(saveDeliveryDraftAgainst({ ...current }, draft)).toBeNull();
    expect(saveDeliveryDraftAgainst(current, { ...draft, scope: { ...deliveryScope, venueId: deliveryId(98) } })).toBeNull();
    const otherStorage = { getItem: (key: string) => localStorage.getItem(key), setItem: (key: string, value: string) => localStorage.setItem(key, value), removeItem: (key: string) => localStorage.removeItem(key) };
    expect(saveDeliveryDraftAgainst(current, draft, otherStorage)).toBeNull();
  });
  it("migrates legacy source/reviews/receipts without inventing planned or arrived observations", () => {
    localStorage.setItem(scopeStorageKey(deliveryScope, "csv"), JSON.stringify({ version: 1, scope: deliveryScope, text: "product,package_count,source_ref\nSame label,6,INV-1\nSame label,2,INV-2", activeRow: 3, reviews: { "3": { product: "Edited label", packageCount: "3", sourceRef: "Edited reference" } }, recorded: [{ row: 2, receiptId: deliveryId(30) }] }));
    let key = 40; const draft = readDeliveryDraft(deliveryScope, () => deliveryId(key++)); expect(draft.rows[0]).toMatchObject({ planned: "", arrived: "", status: "legacy_recorded", legacyReceiptId: deliveryId(30) });
    expect(draft.rows[1]).toMatchObject({ planned: "", arrived: "", accepted: "", product: "Edited label", legacyReview: { packageCount: "3" } }); expect(draft.activeRowId).toBe(draft.rows[1].id);
    const pending = { candidate: deliveryCandidate, submission: deliverySubmission() };
    const recovered = adoptLegacyPending(draft, pending); expect(recovered.rows.at(-1)).toMatchObject({ status: "legacy_pending", planned: "", arrived: "", submission: pending.submission });
  });
  it("recovers a legacy CSV whose raw cells exceeded new row limits once saved operator corrections are applied", () => {
    const longProduct = "P".repeat(260), longCount = "12345678901", longRef = "R".repeat(450);
    const text = `product,package_count,source_ref\n${longProduct},${longCount},${longRef}`;
    localStorage.setItem(scopeStorageKey(deliveryScope, "csv"), JSON.stringify({
      version: 1, scope: deliveryScope, text, activeRow: 2,
      reviews: { "2": { product: "Corrected wine", packageCount: "4", sourceRef: "INV-202" } },
      recorded: [],
    }));
    let key = 40;
    const draft = readDeliveryDraft(deliveryScope, () => deliveryId(key++));
    expect(draft.sourceText).toBe(text);
    expect(draft.activeRowId).toBe(draft.rows[0].id);
    expect(draft.rows[0]).toMatchObject({
      sourceRow: 2,
      sourceProduct: longProduct.slice(0, 200),
      product: "Corrected wine",
      sourceRef: "INV-202",
      planned: "", arrived: "", accepted: "", excluded: "",
      legacyReview: { product: "Corrected wine", packageCount: "4", sourceRef: "INV-202" },
    });
    expect(readDeliveryDraft(deliveryScope, () => deliveryId(99))).toEqual(draft);
  });
  it("projects no cost/currency/private request/digest into public delivery retention", () => {
    const input = { ...deliverySubmission(), cost: { costMinor: "12345", currency: "USD", basis: "per_package" }, costRecord: { id: deliveryId(50), revision: 2 } };
    expect(safeDeliverySubmission(input)).toEqual(deliverySubmission()); expect(JSON.stringify(safeDeliverySubmission(input))).not.toMatch(/cost|currency|hash|12345|USD/);
  });
});
