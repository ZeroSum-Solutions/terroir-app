import { z } from "zod";
import { receiptCostSchema, costRecordReferenceSchema } from "./cost";
import { isLedgerText } from "./text-rules";

export const receivingId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const receivingScopeSchema = z.strictObject({ actorUserId: receivingId, businessId: receivingId, venueId: receivingId });
export const reviewedPackageSchema = z.strictObject({ approvalId: receivingId, packageId: receivingId,
  producerName: z.string().max(1000), wineName: z.string().max(1000), vintageKind: z.enum(["unknown", "non_vintage", "year"]),
  vintageYear: z.number().int().nullable(), packageKind: z.string().max(100), volumeMl: z.number().int().min(50).max(30000),
  countryCode: z.string().nullable(), canonicalIdentity: z.string().max(2000) });
export const receiptSubmissionSchema = z.strictObject({ operationKey: receivingId, approvalId: receivingId, packageId: receivingId,
  packageCount: z.number().int().min(1).max(2147483647), packageVolumeMl: z.number().int().min(50).max(30000),
  sourceRef: z.string().refine((value) => isLedgerText(value, 400)), expectedActorUserId: receivingId,
  cost: receiptCostSchema.nullable().optional(), costRecord: costRecordReferenceSchema.optional() });
export const receivingDraftSchema = z.strictObject({ version: z.literal(1), scope: receivingScopeSchema,
  query: z.string().max(200), packageCount: z.string().max(10), sourceRef: z.string().max(400),
  attempt: z.strictObject({ candidate: reviewedPackageSchema, operationKey: receivingId }).nullable() });
export type ReceivingDraft = z.infer<typeof receivingDraftSchema>;
export type ReceivingScope = z.infer<typeof receivingScopeSchema>;
export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export function receivingStorage(): DraftStorage | null { try { return globalThis.localStorage; } catch { return null; } }
export function scopeStorageKey(scope: ReceivingScope, purpose: string) { return `terroir:receiving:${purpose}:v1:${scope.actorUserId}:${scope.businessId}:${scope.venueId}`; }
export function readReceivingDraft(scope: ReceivingScope, storage = receivingStorage()): ReceivingDraft | null {
  if (!storage) throw new Error("storage_unavailable");
  const raw = storage.getItem(scopeStorageKey(scope, "draft")); if (!raw) return null;
  const result = receivingDraftSchema.parse(JSON.parse(raw));
  if (JSON.stringify(result.scope) !== JSON.stringify(receivingScopeSchema.parse(scope))) throw new Error("scope_mismatch");
  return result;
}
export function saveReceivingDraft(draft: ReceivingDraft, storage = receivingStorage()): boolean {
  if (!storage) return false;
  try { const value = receivingDraftSchema.parse(draft); const raw = JSON.stringify(value); const key = scopeStorageKey(value.scope, "draft");
    storage.setItem(key, raw); return storage.getItem(key) === raw; } catch { return false; }
}
