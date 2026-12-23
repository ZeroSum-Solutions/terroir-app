import { z } from "zod";

import {
  custodyId, custodyScopeSchema, CustodyContractError, expectedVersion,
  parseContract, sameScope, stateVersion, wholeMl, type CustodyScope,
} from "./contract";

const preservation = z.enum(["coravin", "argon", "vacuum", "none"]);
export const physicalBottleSchema = z.strictObject({
  tenantId: custodyId,
  venueId: custodyId,
  bottleId: custodyId,
  lotId: custodyId,
  wineId: custodyId,
  capturedCapacityMl: wholeMl.min(1),
  remainingMl: wholeMl,
  stateVersion,
  status: z.enum(["sealed", "open", "closed"]),
}).superRefine((bottle, ctx) => {
  if (bottle.remainingMl > bottle.capturedCapacityMl
    || (bottle.status === "sealed" && bottle.remainingMl !== bottle.capturedCapacityMl)
    || (bottle.status === "closed" && bottle.remainingMl !== 0)) {
    ctx.addIssue({ code: "custom", message: "Invalid physical bottle volume" });
  }
});
export type PhysicalBottle = z.infer<typeof physicalBottleSchema>;

/** The same physical bottle in the same state: every field, not only its version and level. */
export function sameBottle(a: PhysicalBottle, b: PhysicalBottle): boolean {
  return (Object.keys(physicalBottleSchema.shape) as (keyof PhysicalBottle)[]).every(key => a[key] === b[key]);
}
export const identityPrestateFields = {
  bottleId: custodyId, lotId: custodyId, wineId: custodyId,
  capturedCapacityMl: wholeMl.min(1), expectedVersion,
  expectedRemainingMl: wholeMl,
  expectedStatus: z.enum(["sealed", "open", "closed"]),
};
const base = {
  version: z.literal(1), operationKey: custodyId,
  ...custodyScopeSchema.shape, ...identityPrestateFields,
};
const openInput = z.strictObject({
  operationKey: custodyId, kind: z.literal("open"), preservationMethod: preservation,
});
const pourInput = z.strictObject({
  operationKey: custodyId, kind: z.literal("pour"), amountMl: wholeMl.min(1),
});
const wasteInput = z.strictObject({
  operationKey: custodyId, kind: z.literal("waste"), amountMl: wholeMl.min(1),
  reason: z.string().trim().min(1).max(500),
});
const closeInput = z.strictObject({ operationKey: custodyId, kind: z.literal("close") });
const undoInput = z.strictObject({
  operationKey: custodyId, kind: z.literal("undo"),
  reversalOfOperationKey: custodyId, restoreMl: wholeMl.min(1),
  confirmsSameBottlePresent: z.literal(true),
});
export const serviceInputSchema = z.discriminatedUnion("kind", [
  openInput, pourInput, wasteInput, closeInput, undoInput,
]);
export const serviceCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, kind: z.literal("open"), preservationMethod: preservation }),
  z.strictObject({ ...base, kind: z.literal("pour"), amountMl: wholeMl.min(1) }),
  z.strictObject({ ...base, kind: z.literal("waste"), amountMl: wholeMl.min(1), reason: wasteInput.shape.reason }),
  z.strictObject({ ...base, kind: z.literal("close") }),
  z.strictObject({ ...base, kind: z.literal("undo"),
    reversalOfOperationKey: custodyId, restoreMl: wholeMl.min(1), confirmsSameBottlePresent: z.literal(true) }),
]);
export type ServiceCommand = z.infer<typeof serviceCommandSchema>;
export type ServiceCommandInput = z.infer<typeof serviceInputSchema>;
export type IdentityPrestate = Pick<ServiceCommand,
  "bottleId" | "lotId" | "wineId" | "capturedCapacityMl" | "expectedVersion"
  | "expectedRemainingMl" | "expectedStatus">;

export function parsePhysicalBottle(value: unknown): PhysicalBottle {
  return parseContract(physicalBottleSchema, value);
}

/** Selection is by an explicit physical ID, never by wine, order or fullness. */
export function selectPhysicalBottle(bottles: readonly unknown[], selectedId: unknown): PhysicalBottle {
  const id = parseContract(custodyId, selectedId);
  const parsed = bottles.map(parsePhysicalBottle);
  if (new Set(parsed.map((bottle) => bottle.bottleId)).size !== parsed.length) {
    throw new CustodyContractError("duplicate_bottle_identity");
  }
  const bottle = parsed.find((candidate) => candidate.bottleId === id);
  if (!bottle) throw new CustodyContractError("bottle_selection_required");
  return bottle;
}

export function assertBottleMatches(
  expected: IdentityPrestate, bottle: PhysicalBottle, scope: CustodyScope,
): void {
  if (bottle.tenantId !== scope.tenantId || bottle.venueId !== scope.venueId) {
    throw new CustodyContractError("scope_mismatch");
  }
  if (bottle.bottleId !== expected.bottleId || bottle.lotId !== expected.lotId
    || bottle.wineId !== expected.wineId || bottle.capturedCapacityMl !== expected.capturedCapacityMl) {
    throw new CustodyContractError("bottle_identity_mismatch");
  }
  if (bottle.stateVersion !== expected.expectedVersion
    || bottle.remainingMl !== expected.expectedRemainingMl || bottle.status !== expected.expectedStatus) {
    throw new CustodyContractError("stale_bottle_state");
  }
}

export function createServiceCommand(
  snapshot: unknown, currentScope: unknown, input: unknown,
): ServiceCommand {
  const bottle = parsePhysicalBottle(snapshot);
  const scope = parseContract(custodyScopeSchema, currentScope);
  const intent = parseContract(serviceInputSchema, input);
  const command = parseContract(serviceCommandSchema, {
    version: 1, ...scope, bottleId: bottle.bottleId, lotId: bottle.lotId,
    wineId: bottle.wineId, capturedCapacityMl: bottle.capturedCapacityMl,
    expectedVersion: bottle.stateVersion, expectedRemainingMl: bottle.remainingMl,
    expectedStatus: bottle.status, ...intent,
  });
  previewServiceCommand(command, bottle, scope);
  return command;
}

/** Preview only. A future writer must revalidate authority and state in its transaction. */
export function previewServiceCommand(
  value: unknown, snapshot: unknown, currentScope: unknown,
): PhysicalBottle {
  const command = parseContract(serviceCommandSchema, value);
  const bottle = parsePhysicalBottle(snapshot);
  const scope = parseContract(custodyScopeSchema, currentScope);
  if (!sameScope(command, scope)) throw new CustodyContractError("scope_mismatch");
  assertBottleMatches(command, bottle, scope);
  let remainingMl = bottle.remainingMl;
  let status = bottle.status;
  if (command.kind === "open") {
    if (status !== "sealed") throw new CustodyContractError("bottle_not_sealed");
    status = "open";
  } else {
    if (status !== "open") throw new CustodyContractError("bottle_not_open");
    if (command.kind === "pour" || command.kind === "waste") {
      if (command.amountMl > remainingMl) throw new CustodyContractError("insufficient_bottle_volume");
      remainingMl -= command.amountMl;
    } else if (command.kind === "close") {
      if (remainingMl !== 0) throw new CustodyContractError("explicit_waste_required");
      status = "closed";
    } else if (command.kind === "undo") {
      if (command.reversalOfOperationKey === command.operationKey
        || command.restoreMl > bottle.capturedCapacityMl - remainingMl) {
        throw new CustodyContractError("invalid_reversal");
      }
      // The preview cannot prove the referenced event exists or is reversible.
      remainingMl += command.restoreMl;
    }
  }
  return parsePhysicalBottle({ ...bottle, remainingMl, status, stateVersion: command.expectedVersion + 1 });
}

export function canonicalServicePayload(value: unknown): string {
  return JSON.stringify(parseContract(serviceCommandSchema, value));
}

export const serviceReceiptSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("physical_service"),
  ...custodyScopeSchema.shape, operationKey: custodyId,
  canonicalPayload: z.string(), eventId: custodyId,
  postState: physicalBottleSchema, replayed: z.boolean(),
});

export function matchServiceReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const command = parseContract(serviceCommandSchema, value);
    const result = parseContract(serviceReceiptSchema, receipt);
    if (!sameScope(command, result) || result.operationKey !== command.operationKey
      || result.canonicalPayload !== canonicalServicePayload(command)) return false;
    const expected = previewServiceCommand(command, {
      tenantId: command.tenantId, venueId: command.venueId,
      bottleId: command.bottleId, lotId: command.lotId, wineId: command.wineId,
      capturedCapacityMl: command.capturedCapacityMl, remainingMl: command.expectedRemainingMl,
      stateVersion: command.expectedVersion, status: command.expectedStatus,
    }, { actorId: command.actorId, tenantId: command.tenantId, venueId: command.venueId });
    return JSON.stringify(result.postState) === JSON.stringify(expected);
  } catch {
    return false;
  }
}
