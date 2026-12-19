import { expect } from "vitest";
import type { Balance, ReconciliationInput, ReconciliationResult } from "./contract";

// Synthetic identities and instants only.
export const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const opening = "2026-01-01T12:00:00.000000Z";
export const early = "2026-01-01T11:00:00.000000Z";
export const before = "2026-01-01T18:00:00.000001Z";
export const cutoff = "2026-01-01T18:00:00.000002Z";
export const after = "2026-01-01T18:00:00.000003Z";
export const nextCutoff = "2026-01-02T18:00:00.000000Z";
export const packageId = id(1);
export const base = { packageId, occurredAt: before };
export const receipt = { ...base, kind: "receive" as const, id: id(10), packageCount: 1 };
export const transfer = { ...base, kind: "transfer_in" as const, id: id(11), packageCount: 1, receivedAt: cutoff };
export const sale = {
  ...base, id: id(12), quantityMl: 150, recordedAt: before, financialStatus: "sale" as const,
  sourceSystem: "synthetic_csv_v2" as const, sourceEventId: "line-1", sourceRevision: "a",
  sourceRef: "Synthetic shift", provenance: "synthetic" as const, possibleDuplicateOf: null,
};
export const pour = { ...base, id: id(14), bottleId: id(15), kind: "pour" as const, quantityMl: 150 };
export const link = { id: id(16), observationId: sale.id, physicalEventId: pour.id, linkedAt: before };
export const undo = { ...pour, id: id(17), kind: "undo" as const, occurredAt: cutoff, reversesEventId: pour.id };
export const correction = { ...base, id: id(18), kind: "correction" as const, deltaMl: -90, occurredAt: cutoff };
export const reverse = {
  ...base, id: id(19), kind: "reverse" as const, reversesMovementId: receipt.id, occurredAt: cutoff,
};
export const linked = { observations: [sale], events: [pour], links: [link] };
export const voided = { ...sale, id: id(20), sourceEventId: "line-2", financialStatus: "void" as const };
export const refund = {
  ...sale, id: id(21), sourceEventId: "line-3", financialStatus: "refund" as const, quantityMl: 50,
};
export const duplicate = { ...sale, id: id(22), sourceEventId: "line-4", possibleDuplicateOf: sale.id };
export const abstention = {
  id: id(23), sourceSystem: sale.sourceSystem, sourceEventId: "line-5", sourceRevision: "a",
  occurredAt: before, financialStatus: sale.financialStatus, reason: "No reviewed recipe",
  hint: { id: id(24), packageId, quantityMl: 75 },
};
export function loss(kind: "waste" | "breakage" | "comp", n: number, quantityMl: number,
  physicalEventId: string | null = null) {
  return { ...base, kind, id: id(n), quantityMl, physicalEventId };
}

type Window = { openingAt: string; cutoff: string };
type Inventory = { sealedPackageCount: number; openMl: number };
const split = (ml: number): Inventory => ({ sealedPackageCount: Math.floor(ml / 750), openMl: ml % 750 });

export function shift(countedMl: number, changes: Partial<ReconciliationInput> = {},
  bounds: Window = { openingAt: opening, cutoff }, start: Inventory = split(1500)): ReconciliationInput {
  return {
    scope: { tenantId: id(2), venueId: id(3), actorId: id(4) }, ...bounds,
    packages: [{
      packageId, wineId: id(5), vintageYear: 2021, packageVolumeMl: 750, opening: start,
      count: { sessionId: id(6), eventIds: [id(7)], countedAt: bounds.cutoff, ...split(countedMl) },
    }],
    movements: [], observations: [], unmapped: [], links: [], events: [], ...structuredClone(changes),
  };
}

/**
 * Two adjacent windows over one evidence pool. The stock counted at the first
 * cutoff is, field for field, the opening of the second window.
 */
export function chain(pool: Partial<ReconciliationInput>, countedN: number, countedNext: number,
  boundary = cutoff): [ReconciliationInput, ReconciliationInput] {
  const first = shift(countedN, pool, { openingAt: opening, cutoff: boundary });
  const { sealedPackageCount, openMl } = first.packages[0].count;
  const second = shift(countedNext, pool, { openingAt: boundary, cutoff: nextCutoff },
    { sealedPackageCount, openMl });
  second.packages[0].count.sessionId = id(8);
  return [first, second];
}

export function rows(result: ReconciliationResult): Balance[] {
  return result.rows.map(row => {
    expect(row.status).toBe("available");
    return row as Balance;
  });
}
export const only = (result: ReconciliationResult) => rows(result)[0];

export const table = (row: Balance) =>
  [row.expectedMl, row.physicalMl, row.countedMl, row.varianceMl, row.unexplainedMl];
export const named = (row: Balance) =>
  row.candidates.map(item => [item.kind, item.attributedMl, item.evidenceIds]);
