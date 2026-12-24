import { countPlanSchema, type CountPlan } from "./count-plan";
import { countSessionSchema, type CountSession } from "./count-session";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import type { RecoveryStorage } from "./physical-recovery";

export function countPlanKey(user: string, scope: CustodyScope) {
  const actor = custodyId.parse(user); const context = custodyScopeSchema.parse(scope);
  return `terroir:count-plan:v1:${actor}:${context.actorId}:${context.tenantId}:${context.venueId}`;
}
export function readCountPlan(storage: RecoveryStorage | null, user: string, scope: CustodyScope) {
  if (!storage) throw new Error("count_plan_storage_unavailable");
  const key = countPlanKey(user, scope); const raw = storage.getItem(key);
  const plan = raw === null ? null : countPlanSchema.parse(JSON.parse(raw));
  if (plan && (plan.actorUserId !== user || !sameScope(plan.scope, scope))) throw new Error("count_plan_scope_mismatch");
  return { key, raw, plan };
}
export function saveCountPlan(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null): string {
  const parsed = countPlanSchema.parse(plan); const current = readCountPlan(storage, plan.actorUserId, plan.scope);
  if (current.raw !== expectedRaw) throw new Error("count_plan_changed");
  const raw = JSON.stringify(parsed); storage!.setItem(current.key, raw);
  if (storage!.getItem(current.key) !== raw) throw new Error("count_plan_readback_failed");
  return raw;
}
export function matchingCountSlice(plan: CountPlan, session: CountSession) {
  if (session.version !== 2 || !sameScope(plan.scope, session.scope)) throw new Error("count_plan_session_mismatch");
  const slice = plan.slices.find(value => value.beginOperationKey === session.operationKey);
  if (!slice || JSON.stringify(slice.selector) !== JSON.stringify(session.selector)
    || slice.sessionId !== null && slice.sessionId !== session.sessionId) throw new Error("count_plan_session_mismatch");
  return slice;
}
export function bindCountPlanSession(storage: RecoveryStorage | null, user: string, scope: CustodyScope, value: CountSession) {
  const session = countSessionSchema.parse(value); if (session.version === 1) return;
  const current = readCountPlan(storage, user, scope); if (!current.plan) throw new Error("count_plan_missing");
  const slice = matchingCountSlice(current.plan, session);
  if (["complete", "retired"].includes(slice.status)) throw new Error("count_plan_slice_resolved");
  if (slice.index !== current.plan.currentIndex || !slice.reviewed) throw new Error("count_plan_slice_unreviewed");
  if (slice.status === "active") return current.raw;
  return saveCountPlan(storage, { ...current.plan, slices: current.plan.slices.map(row => row.index === slice.index
    ? { ...row, status: "active", sessionId: session.sessionId } : row) }, current.raw);
}
export function resolveCountPlanSession(storage: RecoveryStorage | null, user: string, scope: CustodyScope, session: CountSession, recorded: boolean) {
  if (session.version === 1) return;
  const current = readCountPlan(storage, user, scope); if (!current.plan) throw new Error("count_plan_missing");
  const slice = matchingCountSlice(current.plan, session);
  const status = recorded ? "complete" as const : "retired" as const;
  if (slice.status === status && current.plan.currentIndex === slice.index + 1) return;
  if (slice.index !== current.plan.currentIndex || !slice.reviewed) throw new Error("count_plan_changed");
  saveCountPlan(storage, { ...current.plan, currentIndex: slice.index + 1,
    slices: current.plan.slices.map(row => row.index === slice.index ? { ...row, status, sessionId: session.sessionId } : row) }, current.raw);
}
/**
 * Explicit replan only after every previous slice is resolved. A resolved plan is not kept: nothing reads it again,
 * and a plan for a big venue is large enough that keeping each one fills the device. Copies earlier versions
 * of this page kept under an archive key are cleared too, where the storage can list its keys.
 */
export function replaceResolvedCountPlan(storage: RecoveryStorage | null, next: CountPlan, expectedRaw: string | null) {
  const current = readCountPlan(storage, next.actorUserId, next.scope);
  if (current.raw !== expectedRaw || current.plan && current.plan.currentIndex !== current.plan.slices.length) throw new Error("count_plan_unresolved");
  const listing = storage as Partial<Storage>, prefix = `${current.key}:archive:`;
  if (typeof listing.key === "function" && typeof listing.length === "number") {
    const old = Array.from({ length: listing.length }, (_, index) => listing.key!(index)).filter((key): key is string => key !== null && key.startsWith(prefix));
    for (const key of old) storage!.removeItem(key);
  }
  return saveCountPlan(storage, next, current.raw);
}

/** Only an explicitly cleared, named begin rejection resolves an unstarted slice. */
export function resolveRejectedCountSlice(storage: RecoveryStorage | null, user: string, scope: CustodyScope,
  operationKey: string, selector: unknown, status: string) {
  if (!["stale", "conflict"].includes(status)) throw new Error("count_rejection_required");
  const current = readCountPlan(storage, user, scope); if (!current.plan) throw new Error("count_plan_missing");
  const slice = current.plan.slices.find(row => row.beginOperationKey === operationKey);
  if (!slice || JSON.stringify(slice.selector) !== JSON.stringify(selector) || slice.sessionId !== null) throw new Error("count_plan_changed");
  if (slice.status === "rejected" && current.plan.currentIndex === slice.index + 1) return;
  if (slice.index !== current.plan.currentIndex || slice.status !== "planned" || !slice.reviewed) throw new Error("count_plan_changed");
  saveCountPlan(storage, { ...current.plan, currentIndex: slice.index + 1,
    slices: current.plan.slices.map(row => row.index === slice.index ? { ...row, status: "rejected" } : row) }, current.raw);
}
