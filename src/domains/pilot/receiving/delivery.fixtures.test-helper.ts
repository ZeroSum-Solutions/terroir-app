import { confirmDeliveryRow, emptyDelivery, newDeliveryRow, type DeliveryRow } from "./delivery-review";
export const deliveryId = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const deliveryScope = { actorUserId: deliveryId(1), businessId: deliveryId(2), venueId: deliveryId(3) };
export const deliveryCandidate = { approvalId: deliveryId(4), packageId: deliveryId(5), producerName: "Same producer", wineName: "Same label", vintageKind: "unknown" as const, vintageYear: null, packageKind: "bottle", volumeMl: 750, countryCode: null, canonicalIdentity: "same label 750 ml" };
export function deliveryRow(patch: Partial<DeliveryRow> = {}) {
  return { ...newDeliveryRow(deliveryId(6), 2, "Same label", "Invoice"), planned: "6", arrived: "5", accepted: "4", excluded: "1", disposition: "damage" as const,
    note: "One arrived package broken; one planned package missing", candidate: deliveryCandidate, operationKey: deliveryId(7), ...patch };
}
export function deliverySubmission(row = deliveryRow()) { return { operationKey: row.operationKey!, approvalId: row.candidate!.approvalId, packageId: row.candidate!.packageId,
  packageCount: Number(row.accepted), packageVolumeMl: row.candidate!.volumeMl, sourceRef: row.sourceRef, expectedActorUserId: deliveryScope.actorUserId }; }
export function reviewedDelivery(row = deliveryRow()) { const reviewed = confirmDeliveryRow(row); return { ...emptyDelivery(deliveryScope), kind: "csv" as const, rows: [reviewed], activeRowId: reviewed.id }; }
