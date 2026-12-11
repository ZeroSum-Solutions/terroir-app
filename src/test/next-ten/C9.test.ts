import { describe, expect, it } from "vitest";
import { deliveryDraftSchema, editDeliveryRow, prepareDeliveryRow, recordDeliveryRow, zeroDeliveryRow, confirmDeliveryRow } from "@/domains/pilot/receiving/delivery-review";
import { readDeliveryDraft, saveDeliveryDraft } from "@/domains/pilot/receiving/delivery-storage";
import { deliveryId, deliveryRow, deliveryScope, reviewedDelivery, deliverySubmission } from "@/domains/pilot/receiving/delivery.fixtures.test-helper";
describe("C9 source acceptance: retained comparison to exact canonical receiving request", () => {
  it("reloads partial/damaged accepted request and receipt while excluded/zero rows create no command", () => {
    localStorage.clear(); const draft = reviewedDelivery(), accepted = prepareDeliveryRow(draft.rows[0], deliverySubmission(draft.rows[0]));
    const zero = zeroDeliveryRow(confirmDeliveryRow(deliveryRow({ id: deliveryId(30), sourceRow: 3, operationKey: deliveryId(31), accepted: "0", excluded: "5" })));
    const retained = deliveryDraftSchema.parse({ ...draft, rows: [accepted, zero] }); expect(saveDeliveryDraft(retained)).toBe(true);
    const restored = readDeliveryDraft(deliveryScope, () => deliveryId(99)); expect(restored.rows[0].submission?.packageCount).toBe(4); expect(restored.rows[1].submission).toBeNull();
    expect(() => editDeliveryRow(restored.rows[0], { accepted: "5" })).toThrow("delivery_attempt_frozen");
    const receipt = { operationKey: accepted.operationKey!, receiptId: deliveryId(40), committedAt: "2026-10-15T00:00:00Z" };
    expect(recordDeliveryRow(restored.rows[0], deliverySubmission(), receipt).receipt).toEqual(receipt);
  });
});
