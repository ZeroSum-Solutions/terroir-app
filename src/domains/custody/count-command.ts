import { z } from "zod";

import {
  custodyId, custodyScopeSchema, CustodyContractError, parseContract,
  sameScope, wholeMl, expectedVersion,
} from "./contract";
import {
  assertBottleMatches, identityPrestateFields, parsePhysicalBottle,
  physicalBottleSchema, type PhysicalBottle,
} from "./physical-command";

const countEntryInputSchema = z.strictObject({
  bottleId: custodyId, expectedVersion,
  targetRemainingMl: wholeMl, note: z.string().max(500).nullable(),
});
export const countEntrySchema = z.strictObject({
  ...identityPrestateFields, expectedStatus: z.literal("open"),
  targetRemainingMl: wholeMl, note: z.string().max(500).nullable(),
}).superRefine((entry, ctx) => {
  if (entry.expectedRemainingMl > entry.capturedCapacityMl
    || entry.targetRemainingMl > entry.capturedCapacityMl) {
    ctx.addIssue({ code: "custom", message: "Count exceeds captured capacity" });
  }
});
export const countCommandSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("physical_count"),
  ...custodyScopeSchema.shape, operationKey: custodyId,
  entries: z.array(countEntrySchema).min(1).max(100),
}).superRefine((command, ctx) => {
  if (new Set(command.entries.map((entry) => entry.bottleId)).size !== command.entries.length) {
    ctx.addIssue({ code: "custom", message: "Duplicate physical bottle" });
  }
}).transform((command) => ({ ...command,
  entries: [...command.entries].sort((a, b) => a.bottleId < b.bottleId ? -1 : a.bottleId > b.bottleId ? 1 : 0),
}));
export type CountCommand = z.infer<typeof countCommandSchema>;

function uniqueSnapshots(snapshots: readonly unknown[]): PhysicalBottle[] {
  const bottles = snapshots.map(parsePhysicalBottle);
  if (new Set(bottles.map((bottle) => bottle.bottleId)).size !== bottles.length) {
    throw new CustodyContractError("duplicate_bottle_identity");
  }
  return bottles;
}

export function createCountCommand(
  operationKey: unknown, currentScope: unknown, requestedEntries: unknown,
  snapshots: readonly unknown[],
): CountCommand {
  const scope = parseContract(custodyScopeSchema, currentScope);
  const entries = parseContract(z.array(countEntryInputSchema).min(1).max(100), requestedEntries);
  const bottles = uniqueSnapshots(snapshots);
  const command = parseContract(countCommandSchema, {
    version: 1, kind: "physical_count", ...scope, operationKey,
    entries: entries.map((entry) => {
      const bottle = bottles.find((item) => item.bottleId === entry.bottleId);
      if (!bottle) throw new CustodyContractError("bottle_selection_required");
      return { ...entry, lotId: bottle.lotId, wineId: bottle.wineId,
        capturedCapacityMl: bottle.capturedCapacityMl,
        expectedRemainingMl: bottle.remainingMl, expectedStatus: bottle.status };
    }),
  });
  previewCountCommand(command, bottles, scope);
  return command;
}

/** Validates every entry before returning any predicted effect; never mutates snapshots. */
export function previewCountCommand(
  value: unknown, snapshots: readonly unknown[], currentScope: unknown,
): PhysicalBottle[] {
  const command = parseContract(countCommandSchema, value);
  const scope = parseContract(custodyScopeSchema, currentScope);
  if (!sameScope(command, scope)) throw new CustodyContractError("scope_mismatch");
  const bottles = uniqueSnapshots(snapshots);
  return command.entries.map((entry) => {
    const bottle = bottles.find((item) => item.bottleId === entry.bottleId);
    if (!bottle) throw new CustodyContractError("bottle_selection_required");
    assertBottleMatches(entry, bottle, scope);
    return parsePhysicalBottle({ ...bottle, remainingMl: entry.targetRemainingMl,
      stateVersion: entry.expectedVersion + 1 });
  });
}

export function canonicalCountPayload(value: unknown): string {
  return JSON.stringify(parseContract(countCommandSchema, value));
}

export const countReceiptSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("physical_count"),
  ...custodyScopeSchema.shape, operationKey: custodyId, canonicalPayload: z.string(),
  replayed: z.boolean(), sessionId: custodyId.optional(),
  entries: z.array(z.strictObject({
    entryOrdinal: z.number().int().min(0).max(99), eventId: custodyId,
    postState: physicalBottleSchema,
  })).min(1).max(100),
});

export function matchCountReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const command = parseContract(countCommandSchema, value);
    const result = parseContract(countReceiptSchema, receipt);
    if (!sameScope(command, result) || result.operationKey !== command.operationKey
      || result.canonicalPayload !== canonicalCountPayload(command)
      || result.entries.length !== command.entries.length
      || new Set(result.entries.map((entry) => entry.eventId)).size !== result.entries.length) return false;
    return result.entries.every((entry, index) => {
      const requested = command.entries[index];
      const expected = parsePhysicalBottle({
        tenantId: command.tenantId, venueId: command.venueId,
        bottleId: requested.bottleId, lotId: requested.lotId, wineId: requested.wineId,
        capturedCapacityMl: requested.capturedCapacityMl, remainingMl: requested.targetRemainingMl,
        stateVersion: requested.expectedVersion + 1, status: "open",
      });
      return entry.entryOrdinal === index && JSON.stringify(entry.postState) === JSON.stringify(expected);
    });
  } catch {
    return false;
  }
}
