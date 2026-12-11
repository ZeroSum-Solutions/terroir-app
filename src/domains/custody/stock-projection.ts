import { z } from "zod";

import { custodyId, custodyScopeSchema, CustodyContractError, parseContract, wholeMl } from "./contract";
import { physicalBottleSchema } from "./physical-command";

const locationSchema = z.strictObject({ binId: custodyId, label: z.string().min(1).max(200) });
export const stockDisplayRowSchema = z.strictObject({
  tenantId: custodyId, venueId: custodyId, wineId: custodyId,
  wineName: z.string().min(1).max(300), producerName: z.string().max(300),
  vintageYear: z.number().int().min(1000).max(9999).nullable(),
  packageVolumeMl: wholeMl.min(1), sealedPackageCount: wholeMl,
  locations: z.array(locationSchema).max(100),
  openBottles: z.array(physicalBottleSchema).max(100),
}).superRefine((row, ctx) => {
  const validBottles = row.openBottles.every((bottle) => bottle.tenantId === row.tenantId
    && bottle.venueId === row.venueId && bottle.wineId === row.wineId && bottle.status === "open");
  if (!validBottles || new Set(row.openBottles.map((b) => b.bottleId)).size !== row.openBottles.length
    || new Set(row.locations.map((location) => location.binId)).size !== row.locations.length) {
    ctx.addIssue({ code: "custom", message: "Invalid stock projection identities" });
  }
});
export type StockDisplayRow = z.infer<typeof stockDisplayRowSchema>;

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CustodyContractError("invalid_projection");
  }
  return value as Record<string, unknown>;
}

/** Explicit allowlist at every level: never spread provider/SQL rows or source JSON. */
export function projectCostFreeStockRow(value: unknown, currentScope: unknown): StockDisplayRow {
  const scope = parseContract(custodyScopeSchema, currentScope);
  const row = record(value);
  if (parseContract(custodyId, row.tenantId) !== scope.tenantId
    || parseContract(custodyId, row.venueId) !== scope.venueId) {
    throw new CustodyContractError("scope_mismatch");
  }
  if (!Array.isArray(row.locations) || !Array.isArray(row.openBottles)
    || row.locations.length > 100 || row.openBottles.length > 100) {
    throw new CustodyContractError("invalid_projection");
  }
  const projected = parseContract(stockDisplayRowSchema, {
    tenantId: row.tenantId, venueId: row.venueId, wineId: row.wineId,
    wineName: row.wineName, producerName: row.producerName, vintageYear: row.vintageYear,
    packageVolumeMl: row.packageVolumeMl, sealedPackageCount: row.sealedPackageCount,
    locations: row.locations.map((value) => {
      const location = record(value);
      return { binId: location.binId, label: location.label };
    }),
    openBottles: row.openBottles.map((value) => {
      const bottle = record(value);
      return { tenantId: bottle.tenantId, venueId: bottle.venueId, bottleId: bottle.bottleId,
        lotId: bottle.lotId, wineId: bottle.wineId, capturedCapacityMl: bottle.capturedCapacityMl,
        remainingMl: bottle.remainingMl, stateVersion: bottle.stateVersion, status: bottle.status };
    }),
  });
  return projected;
}

export function projectCostFreeStockRows(values: readonly unknown[], currentScope: unknown): StockDisplayRow[] {
  if (values.length > 1000) throw new CustodyContractError("projection_too_large");
  const rows = values.map((value) => projectCostFreeStockRow(value, currentScope));
  const ids = rows.flatMap((row) => row.openBottles.map((bottle) => bottle.bottleId));
  if (new Set(ids).size !== ids.length) throw new CustodyContractError("duplicate_bottle_identity");
  return rows;
}
