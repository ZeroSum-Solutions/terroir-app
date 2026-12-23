import { z } from "zod";
import { custodyId, custodyScopeSchema, CustodyContractError, parseContract, sameScope, wholeMl } from "./contract";
import { assertBottleMatches, identityPrestateFields, parsePhysicalBottle, physicalBottleSchema, type PhysicalBottle } from "./physical-command";

/** Write-offs, whole-bottle sales, their undo, and comps (migration 0176). */
export const WRITE_OFF_REASONS = ["broken", "corked", "spoiled", "spilled", "other"] as const;
export const COMP_REASONS = ["guest", "staff", "tasting", "other"] as const;
export const writeOffReasonSchema = z.enum(WRITE_OFF_REASONS);
export const compReasonSchema = z.enum(COMP_REASONS);
export type WriteOffReason = z.infer<typeof writeOffReasonSchema>;
export type CompReason = z.infer<typeof compReasonSchema>;
/** Always sent. "other" says nothing by itself, so it needs words. */
export const lossNoteSchema = z.string().trim().min(1).max(500).nullable();
const noteForOther = (value: { reason?: string; note?: string | null }) => value.reason !== "other" || !!value.note;

/** The key order here is the order the database repeats in the receipt (stock_internal.disposal_fields). */
const base = { version: z.literal(1), operationKey: custodyId, ...custodyScopeSchema.shape, ...identityPrestateFields };
const writeOffFields = { kind: z.literal("write_off"), reason: writeOffReasonSchema, note: lossNoteSchema };
const saleFields = { kind: z.literal("sell_bottle") };
const undoFields = { kind: z.literal("undo"), reversalOfOperationKey: custodyId, restoreMl: wholeMl.min(1),
  restoreStatus: z.enum(["sealed", "open"]), confirmsSameBottlePresent: z.literal(true) };
export const disposalInputSchema = z.discriminatedUnion("kind", [
  z.strictObject({ operationKey: custodyId, ...writeOffFields }).refine(noteForOther),
  z.strictObject({ operationKey: custodyId, ...saleFields }),
  z.strictObject({ operationKey: custodyId, ...undoFields }),
]);
export const disposalCommandSchema = z.discriminatedUnion("kind", [
  z.strictObject({ ...base, ...writeOffFields }).refine(noteForOther),
  z.strictObject({ ...base, ...saleFields }),
  z.strictObject({ ...base, ...undoFields }),
]);
export type DisposalCommand = z.infer<typeof disposalCommandSchema>;
export type DisposalInput = z.infer<typeof disposalInputSchema>;

export function createDisposalCommand(snapshot: unknown, currentScope: unknown, input: unknown): DisposalCommand {
  const bottle = parsePhysicalBottle(snapshot);
  const scope = parseContract(custodyScopeSchema, currentScope);
  const command = parseContract(disposalCommandSchema, {
    version: 1, ...scope, bottleId: bottle.bottleId, lotId: bottle.lotId, wineId: bottle.wineId,
    capturedCapacityMl: bottle.capturedCapacityMl, expectedVersion: bottle.stateVersion,
    expectedRemainingMl: bottle.remainingMl, expectedStatus: bottle.status, ...parseContract(disposalInputSchema, input),
  });
  previewDisposalCommand(command, bottle, scope);
  return command;
}

/** Preview only. The database checks authority and state again in its own transaction. */
export function previewDisposalCommand(value: unknown, snapshot: unknown, currentScope: unknown): PhysicalBottle {
  const command = parseContract(disposalCommandSchema, value);
  const bottle = parsePhysicalBottle(snapshot);
  const scope = parseContract(custodyScopeSchema, currentScope);
  if (!sameScope(command, scope)) throw new CustodyContractError("scope_mismatch");
  assertBottleMatches(command, bottle, scope);
  const stateVersion = command.expectedVersion + 1;
  if (command.kind === "undo") {
    if (bottle.status !== "closed") throw new CustodyContractError("bottle_not_closed");
    if (command.reversalOfOperationKey === command.operationKey || command.restoreMl > bottle.capturedCapacityMl
      || (command.restoreStatus === "sealed" && command.restoreMl !== bottle.capturedCapacityMl)) {
      throw new CustodyContractError("invalid_reversal");
    }
    // The preview cannot prove the referenced write-off exists or is still the bottle's last entry.
    return parsePhysicalBottle({ ...bottle, remainingMl: command.restoreMl, status: command.restoreStatus, stateVersion });
  }
  if (command.kind === "sell_bottle" && bottle.status !== "sealed") throw new CustodyContractError("bottle_not_sealed");
  if (bottle.status === "closed" || bottle.remainingMl === 0) throw new CustodyContractError("nothing_to_write_off");
  return parsePhysicalBottle({ ...bottle, remainingMl: 0, status: "closed", stateVersion });
}

export function canonicalDisposalPayload(value: unknown): string {
  return JSON.stringify(parseContract(disposalCommandSchema, value));
}

export const disposalReceiptSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("bottle_disposal"), ...custodyScopeSchema.shape, operationKey: custodyId,
  canonicalPayload: z.string(), eventId: custodyId, postState: physicalBottleSchema, replayed: z.boolean(),
});

export function matchDisposalReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const command = parseContract(disposalCommandSchema, value);
    const result = parseContract(disposalReceiptSchema, receipt);
    if (!sameScope(command, result) || result.operationKey !== command.operationKey
      || result.canonicalPayload !== canonicalDisposalPayload(command)) return false;
    const expected = previewDisposalCommand(command, {
      tenantId: command.tenantId, venueId: command.venueId, bottleId: command.bottleId, lotId: command.lotId,
      wineId: command.wineId, capturedCapacityMl: command.capturedCapacityMl, remainingMl: command.expectedRemainingMl,
      stateVersion: command.expectedVersion, status: command.expectedStatus,
    }, { actorId: command.actorId, tenantId: command.tenantId, venueId: command.venueId });
    return JSON.stringify(result.postState) === JSON.stringify(expected);
  } catch { return false; }
}

/** A comp marks one recorded pour as given away. It moves no stock (key order: stock_internal.pour_comp_fields). */
export const pourCompCommandSchema = z.strictObject({
  version: z.literal(1), operationKey: custodyId, ...custodyScopeSchema.shape, bottleId: custodyId,
  pourEventId: custodyId, amountMl: wholeMl.min(1), kind: z.literal("comp"), reason: compReasonSchema, note: lossNoteSchema,
}).refine(noteForOther);
export type PourCompCommand = z.infer<typeof pourCompCommandSchema>;
export type CompablePour = { eventId: string; bottleId: string; kind: string; before: PhysicalBottle; after: PhysicalBottle };

export function createPourCompCommand(event: CompablePour, currentScope: unknown,
  input: { operationKey: string; reason: string; note: string | null }): PourCompCommand {
  const scope = parseContract(custodyScopeSchema, currentScope);
  if (event.before.tenantId !== scope.tenantId || event.before.venueId !== scope.venueId) throw new CustodyContractError("scope_mismatch");
  if (event.kind !== "pour" || event.before.bottleId !== event.bottleId) throw new CustodyContractError("pour_required");
  return parseContract(pourCompCommandSchema, { version: 1, operationKey: input.operationKey, ...scope, bottleId: event.bottleId,
    pourEventId: event.eventId, amountMl: event.before.remainingMl - event.after.remainingMl, kind: "comp",
    reason: input.reason, note: input.note });
}
export function canonicalPourCompPayload(value: unknown): string {
  return JSON.stringify(parseContract(pourCompCommandSchema, value));
}
export const pourCompReceiptSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("pour_comp"), ...custodyScopeSchema.shape, operationKey: custodyId,
  canonicalPayload: z.string(), compId: custodyId, pourEventId: custodyId, stockEffect: z.literal("none"), replayed: z.boolean(),
});
export function matchPourCompReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const command = parseContract(pourCompCommandSchema, value);
    const result = parseContract(pourCompReceiptSchema, receipt);
    return sameScope(command, result) && result.operationKey === command.operationKey
      && result.pourEventId === command.pourEventId && result.canonicalPayload === canonicalPourCompPayload(command);
  } catch { return false; }
}
