import { z } from "zod";
import { beginCountSelectorSchema, countSelectorKeys } from "./count-selector";
import { custodyId, custodyScopeSchema, parseContract, sameScope } from "./contract";
import { canonicalCountSessionPayload, countSessionCommandSchema, countSessionSchema, matchCountSessionReceipt } from "./count-session";
import { canonicalServicePayload, matchServiceReceipt, serviceCommandSchema, serviceReceiptSchema } from "./physical-command";
import { canonicalDisposalPayload, canonicalPourCompPayload, disposalCommandSchema, matchDisposalReceipt, matchPourCompReceipt, pourCompCommandSchema } from "./write-off";

const base = { version: z.literal(1), actorUserId: custodyId, scope: custodyScopeSchema, operationKey: custodyId };
export const beginCountCommandSchema = beginCountSelectorSchema;
export const materializeCommandSchema = z.strictObject({ version: z.literal(1), lotId: custodyId });
export const physicalRequestSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("service"), command: serviceCommandSchema }),
  z.strictObject({ ...base, action: z.literal("materialize"), command: materializeCommandSchema }),
  z.strictObject({ ...base, action: z.literal("begin_count"), command: beginCountCommandSchema }),
  z.strictObject({ ...base, action: z.literal("count"), command: countSessionCommandSchema }),
  /** A write-off, a whole-bottle sale, or the undo of one. */
  z.strictObject({ ...base, action: z.literal("write_off"), command: disposalCommandSchema }),
  z.strictObject({ ...base, action: z.literal("comp"), command: pourCompCommandSchema }),
]).refine((request) => request.action === "materialize" || request.action === "begin_count"
  || (request.operationKey === request.command.operationKey && sameScope(request.scope, request.command)));
export type PhysicalRequest = z.infer<typeof physicalRequestSchema>;
/** The most bottles one delivery can be set up with; the database refuses more. */
export const SETUP_MAX_BOTTLES = 1000;
export const materializeReceiptSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("physical_materialize"), ...custodyScopeSchema.shape,
  operationKey: custodyId, lotId: custodyId, bottleIds: z.array(custodyId).min(1).max(SETUP_MAX_BOTTLES), replayed: z.boolean(),
}).refine((receipt) => new Set(receipt.bottleIds).size === receipt.bottleIds.length);
export function canonicalPhysicalRequest(value: unknown): string {
  return JSON.stringify(parseContract(physicalRequestSchema, value));
}
export function matchesPhysicalReceipt(value: unknown, receipt: unknown): boolean {
  try {
    const request = parseContract(physicalRequestSchema, value);
    if (request.action === "service") return matchServiceReceipt(request.command, receipt);
    if (request.action === "count") return matchCountSessionReceipt(request.command, receipt);
    if (request.action === "write_off") return matchDisposalReceipt(request.command, receipt);
    if (request.action === "comp") return matchPourCompReceipt(request.command, receipt);
    if (request.action === "materialize") {
      const result = parseContract(materializeReceiptSchema, receipt);
      return sameScope(request.scope, result) && result.operationKey === request.operationKey && result.lotId === request.command.lotId;
    }
    const result = parseContract(countSessionSchema, receipt);
    const sameIds = (left: string[], right: string[]) => left.length === right.length
      && [...left].sort().every((id, index) => id === [...right].sort()[index]);
    if (request.command.version === 2) {
      if (result.version !== 2 || JSON.stringify(request.command) !== JSON.stringify(result.selector)) return false;
      const returned = [...result.bottles.map(bottle => `bottle:${bottle.bottleId}`), ...result.lots.map(lot => `lot:${lot.lotId}:${lot.custodyLocationId}`)].sort();
      return sameScope(request.scope, result.scope) && request.operationKey === result.operationKey
        && JSON.stringify(countSelectorKeys(request.command)) === JSON.stringify(returned);
    }
    return result.version === 1 && sameScope(request.scope, result.scope) && request.operationKey === result.operationKey
      && sameIds(request.command.bottleIds, result.bottles.map((bottle) => bottle.bottleId))
      && sameIds(request.command.lotIds, [...new Set(result.lots.map((lot) => lot.lotId))]);
  } catch { return false; }
}
/** Payload strings are produced only from validated commands, never raw request text. */
export function commandPayload(request: PhysicalRequest): string {
  if (request.action === "service") return canonicalServicePayload(request.command);
  if (request.action === "count") return canonicalCountSessionPayload(request.command);
  if (request.action === "write_off") return canonicalDisposalPayload(request.command);
  if (request.action === "comp") return canonicalPourCompPayload(request.command);
  return JSON.stringify(request.command);
}
export function parseServiceReceipt(value: unknown) { return parseContract(serviceReceiptSchema, value); }
