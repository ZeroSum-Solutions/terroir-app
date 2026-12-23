import { z } from "zod";
import { isLedgerText } from "@/domains/pilot/receiving/text-rules";

import type { LookupCandidateView, PilotScopeView, ReceiptSubmission } from "./receiving-api";

const UUID = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scopeSchema = z.strictObject({
  actorUserId: UUID,
  businessId: z.string().min(1),
  venueId: z.string().min(1),
});
const submissionSchema = z.strictObject({
  operationKey: UUID,
  approvalId: UUID,
  packageId: UUID,
  packageCount: z.number().int().min(1).max(2_147_483_647),
  packageVolumeMl: z.number().int().min(50).max(30_000),
  sourceRef: z.string().refine((value) => isLedgerText(value, 400)),
  expectedActorUserId: UUID,
});
const candidateSchema = z.strictObject({
  approvalId: UUID,
  packageId: UUID,
  producerName: z.string(),
  wineName: z.string(),
  vintageKind: z.enum(["unknown", "non_vintage", "year"]),
  vintageYear: z.number().int().nullable(),
  packageKind: z.string(),
  volumeMl: z.number().int().min(50).max(30_000),
  countryCode: z.string().nullable(),
  canonicalIdentity: z.string(),
});
const pendingSchema = z.strictObject({
  version: z.literal(1),
  scope: scopeSchema,
  candidate: candidateSchema,
  submission: submissionSchema,
}).superRefine((value, context) => {
  const { candidate, submission, scope } = value;
  if (candidate.approvalId !== submission.approvalId
    || candidate.packageId !== submission.packageId
    || candidate.volumeMl !== submission.packageVolumeMl
    || scope.actorUserId !== submission.expectedActorUserId) {
    context.addIssue({ code: "custom", message: "pending identity mismatch" });
  }
});

export type PendingReceipt = z.infer<typeof pendingSchema>;
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type PendingRead =
  | { kind: "none" }
  | { kind: "pending"; operation: PendingReceipt }
  | { kind: "blocked" };

function storage(): StorageLike | null {
  try { return globalThis.localStorage; } catch { return null; }
}

type Scope = Pick<PilotScopeView, "actorUserId" | "businessId" | "venueId">;
function partition(scope: Scope): z.infer<typeof scopeSchema> | null {
  // Only these identity fields are persisted, never names, role or grants.
  const selected = scopeSchema.safeParse({
    actorUserId: scope.actorUserId,
    businessId: scope.businessId,
    venueId: scope.venueId,
  });
  return selected.success ? selected.data : null;
}

function key(scope: z.infer<typeof scopeSchema>): string {
  return `terroir:pending-receipt:${scope.actorUserId}:${encodeURIComponent(scope.businessId)}:${encodeURIComponent(scope.venueId)}`;
}

const refusedSchema = z.strictObject({ version: z.literal(1), scope: scopeSchema, keys: z.array(UUID) });
/** The oldest key goes first. It only has to outlast the other open tabs that still hold a copy of that request. */
const REFUSED_LIMIT = 100;

function refusedKeys(context: z.infer<typeof scopeSchema>): string[] {
  const raw = storage()?.getItem(refusedKey(context)) ?? null;
  // A list that can't be understood proves nothing, so its requests are simply asked again.
  try { const saved = refusedSchema.parse(raw === null ? null : JSON.parse(raw)); return JSON.stringify(saved.scope) === JSON.stringify(context) ? saved.keys : []; } catch { return []; }
}
function refusedKey(context: z.infer<typeof scopeSchema>): string { return key(context).replace("pending-receipt", "refused-receipts"); }

export function isRefusedReceipt(scope: Scope, operationKey: string): boolean {
  const context = partition(scope);
  return context !== null && refusedKeys(context).includes(operationKey);
}

/**
 * Keeps the key of a request that the server refused with `not_approved`: nothing is recorded under it, and it must never be sent again.
 * No other answer proves that, so nothing else may be kept here. True only for the tab that added the key. False when another tab
 * did so first, or when it can't be kept: the caller then opens nothing.
 */
export function addRefusedReceipt(scope: Scope, operationKey: string): boolean {
  const context = partition(scope), target = storage();
  if (!context || !target) return false;
  try {
    const keys = refusedKeys(context);
    if (keys.includes(operationKey)) return false;
    const raw = JSON.stringify({ version: 1, scope: context, keys: [...keys, operationKey].slice(-REFUSED_LIMIT) });
    target.setItem(refusedKey(context), raw);
    return target.getItem(refusedKey(context)) === raw;
  } catch { return false; }
}

/** The stored copy as text. A copy of a refused request counts as absent, and is removed unless the storage is only being looked at. */
function storedCopy(from: StorageLike, context: z.infer<typeof scopeSchema>, remove: boolean): string | null {
  const raw = from.getItem(key(context));
  if (raw === null || raw.length > 32_768) return raw;
  const saved = pendingSchema.safeParse(JSON.parse(raw));
  if (!saved.success || !refusedKeys(context).includes(saved.data.submission.operationKey)) return raw;
  if (remove) { from.removeItem(key(context)); if (from.getItem(key(context)) !== null) throw new Error("refused_copy_not_removed"); }
  return null;
}

export function readPendingReceipt(scope: PilotScopeView, target = storage()): PendingRead {
  const context = partition(scope);
  if (!context || !target) return { kind: "blocked" };
  try {
    const own = target === storage();
    let raw = storedCopy(target, context, own);
    if (own) {
      const legacy = storedCopy(globalThis.sessionStorage, context, own);
      if (legacy !== null) {
        if (legacy.length > 32768) return { kind: "blocked" };
        if (raw !== null && raw !== legacy) return { kind: "blocked" };
        const parsed = pendingSchema.parse(JSON.parse(legacy));
        if (JSON.stringify(parsed.scope) !== JSON.stringify(context)) return { kind: "blocked" };
        if (raw === null) { target.setItem(key(context), legacy); if (target.getItem(key(context)) !== legacy) return { kind: "blocked" }; raw = legacy; }
      }
    }
    if (raw === null) return { kind: "none" };
    if (raw.length > 32_768) return { kind: "blocked" };
    const parsed = pendingSchema.safeParse(JSON.parse(raw));
    if (!parsed.success || JSON.stringify(parsed.data.scope) !== JSON.stringify(context)) {
      return { kind: "blocked" };
    }
    return { kind: "pending", operation: parsed.data };
  } catch { return { kind: "blocked" }; }
}

export function preparePendingReceipt(
  scope: PilotScopeView,
  candidate: LookupCandidateView,
  submission: ReceiptSubmission,
  target = storage(),
): PendingReceipt | null {
  const context = partition(scope);
  if (!context || !target) return null;
  const parsed = pendingSchema.safeParse({ version: 1, scope: context, candidate, submission });
  if (!parsed.success) return null;
  try {
    const previous = readPendingReceipt(scope, target);
    const raw = JSON.stringify(parsed.data);
    if (raw.length > 32_768) return null;
    if (previous.kind === "blocked" || refusedKeys(context).includes(submission.operationKey)
      || (previous.kind === "pending" && JSON.stringify(previous.operation) !== raw)) return null;
    target.setItem(key(context), raw);
    return target.getItem(key(context)) === raw ? parsed.data : null;
  } catch { return null; }
}

/** An uncertain request never expires or clears merely because it is old. */
export function completePendingReceipt(
  scope: PilotScopeView,
  expected: PendingReceipt,
  target = storage(),
): boolean {
  const context = partition(scope);
  if (!context || !target) return false;
  try {
    const current = readPendingReceipt(scope, target);
    if (current.kind !== "pending" || JSON.stringify(current.operation) !== JSON.stringify(expected)) return false;
    if (target === storage()) {
      const legacy = globalThis.sessionStorage.getItem(key(context));
      if (legacy !== null && legacy !== JSON.stringify(expected)) return false;
      globalThis.sessionStorage.removeItem(key(context));
      if (globalThis.sessionStorage.getItem(key(context)) !== null) return false;
    }
    target.removeItem(key(context));
    return target.getItem(key(context)) === null;
  } catch { return false; }
}
