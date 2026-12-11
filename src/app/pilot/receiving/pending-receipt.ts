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

function partition(scope: PilotScopeView): z.infer<typeof scopeSchema> | null {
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

export function readPendingReceipt(scope: PilotScopeView, target = storage()): PendingRead {
  const context = partition(scope);
  if (!context || !target) return { kind: "blocked" };
  try {
    let raw = target.getItem(key(context));
    if (target === storage()) {
      const legacy = globalThis.sessionStorage.getItem(key(context));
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
    if (previous.kind === "blocked"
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
