import { countPlanSchema, type CountPlan } from "./count-plan";
import { isDeviceFull, parseCountPlan, pruneCountPlanArchives, savingRoom, serializeCountPlan } from "./count-plan-storage";
import { countSessionSchema, type CountSession } from "./count-session";
import { custodyId, custodyScopeSchema, sameScope, type CustodyScope } from "./contract";
import { readPhysicalJournalSnapshot, type RecoveryStorage } from "./physical-recovery";

export function countPlanKey(user: string, scope: CustodyScope) {
  const actor = custodyId.parse(user); const context = custodyScopeSchema.parse(scope);
  return `terroir:count-plan:v1:${actor}:${context.actorId}:${context.tenantId}:${context.venueId}`;
}
export function readCountPlan(storage: RecoveryStorage | null, user: string, scope: CustodyScope) {
  if (!storage) throw new Error("count_plan_storage_unavailable");
  const key = countPlanKey(user, scope); const raw = storage.getItem(key);
  const plan = raw === null ? null : parseCountPlan(raw);
  if (plan && (plan.actorUserId !== user || !sameScope(plan.scope, scope))) throw new Error("count_plan_scope_mismatch");
  return { key, raw, plan };
}
export function saveCountPlan(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null): string {
  const parsed = countPlanSchema.parse(plan); const current = readCountPlan(storage, plan.actorUserId, plan.scope);
  if (current.raw !== expectedRaw) throw new Error("count_plan_changed");
  const raw = serializeCountPlan(parsed); savingRoom(storage!, current.key, () => storage!.setItem(current.key, raw));
  if (storage!.getItem(current.key) !== raw) throw new Error("count_plan_readback_failed");
  return raw;
}
/**
 * A change a person makes to the plan before counting. It waits while a start that names one of these parts was sent and
 * has no count here yet, from this tab or another: the answer has to find the plan it was sent with.
 */
export function editCountPlan(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null): string {
  const request = readPhysicalJournalSnapshot(storage, plan.actorUserId, plan.scope, "count").journal?.request;
  const saved = readCountPlan(storage, plan.actorUserId, plan.scope).plan;
  if (request?.action === "begin_count" && saved?.slices.some(slice => slice.beginOperationKey === request.operationKey && slice.status === "planned")) {
    throw new Error("count_begin_pending");
  }
  return saveCountPlan(storage, plan, expectedRaw);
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
  // The review was needed to send the start. Once the server has started it, only its place in the plan matters.
  if (slice.index !== current.plan.currentIndex) throw new Error("count_plan_changed");
  if (slice.status === "active") return current.raw;
  return saveCountPlan(storage, { ...current.plan, slices: current.plan.slices.map(row => row.index === slice.index
    ? { ...row, status: "active", sessionId: session.sessionId } : row) }, current.raw);
}
function completeSlice(storage: RecoveryStorage | null, current: ReturnType<typeof readCountPlan>, index: number, sessionId: string) {
  const plan = current.plan!;
  if (plan.slices[index].status === "complete") return;
  if (index > plan.currentIndex) throw new Error("count_plan_changed");
  saveCountPlan(storage, { ...plan, currentIndex: Math.max(plan.currentIndex, index + 1),
    slices: plan.slices.map(row => row.index === index ? { ...row, status: "complete", sessionId } : row) }, current.raw);
}
/** The part was recorded: the plan moves on to the next one. */
export function completeCountPlanSession(storage: RecoveryStorage | null, user: string, scope: CustodyScope, session: CountSession) {
  if (session.version === 1) return;
  const current = readCountPlan(storage, user, scope); if (!current.plan) throw new Error("count_plan_missing");
  completeSlice(storage, current, matchingCountSlice(current.plan, session).index, session.sessionId);
}
/** A sent count whose numbers are no longer on this device turned out to be recorded: its part says so. */
export function completeSentCountSlice(storage: RecoveryStorage | null, user: string, scope: CustodyScope, countOperationKey: string, sessionId: string) {
  const current = readCountPlan(storage, user, scope);
  const slice = current.plan?.slices.find(row => row.countOperationKey === countOperationKey && row.sessionId === sessionId);
  if (slice) completeSlice(storage, current, slice.index, sessionId);
}
/** The same part is ready to count again, with new keys and a new review. */
function restartSlice(storage: RecoveryStorage | null, current: ReturnType<typeof readCountPlan>, index: number, uuid: () => string) {
  const plan = current.plan!;
  if (index < plan.currentIndex) return;
  if (index !== plan.currentIndex) throw new Error("count_plan_changed");
  saveCountPlan(storage, { ...plan, slices: plan.slices.map(row => row.index === index
    ? { ...row, beginOperationKey: uuid(), countOperationKey: uuid(), status: "planned", sessionId: null, reviewed: false } : row) }, current.raw);
}
/**
 * The person closed the part without recording it, so it starts again. A plan that no longer names this session's
 * start was already changed this way, so repeating it does nothing; so does a part that an earlier version set aside.
 */
export function restartCountPlanSession(storage: RecoveryStorage | null, user: string, scope: CustodyScope, session: CountSession, uuid: () => string) {
  if (session.version === 1) return;
  const current = readCountPlan(storage, user, scope);
  if (!current.plan?.slices.some(row => row.beginOperationKey === session.operationKey)) return;
  restartSlice(storage, current, matchingCountSlice(current.plan, session).index, uuid);
}
/** A sent count whose numbers are no longer on this device was refused: its part starts again. Repeating it does nothing. */
export function restartSentCountSlice(storage: RecoveryStorage | null, user: string, scope: CustodyScope, countOperationKey: string, sessionId: string, uuid: () => string) {
  const current = readCountPlan(storage, user, scope);
  const slice = current.plan?.slices.find(row => row.countOperationKey === countOperationKey && row.sessionId === sessionId);
  if (slice) restartSlice(storage, current, slice.index, uuid);
}
/**
 * The person leaves the part that comes next out of this count, so the plan can go on without it. It is saved as
 * "rejected", like a part whose start was refused: earlier versions of the app read that word, and both stay uncounted.
 */
export function skipCountSlice(storage: RecoveryStorage | null, plan: CountPlan, expectedRaw: string | null): { plan: CountPlan; raw: string } {
  const slice = plan.slices[plan.currentIndex];
  if (slice?.status !== "planned") throw new Error("count_plan_changed");
  const next: CountPlan = { ...plan, currentIndex: plan.currentIndex + 1,
    slices: plan.slices.map(row => row.index === slice.index ? { ...row, status: "rejected", reviewed: false } : row) };
  return { plan: next, raw: editCountPlan(storage, next, expectedRaw) };
}
/** Finished plans kept beside the current one. */
const ARCHIVES_KEPT = 2;
/** Explicit replan only after every previous slice is resolved; archive exact bytes, unless the device has no room for that. */
export function replaceResolvedCountPlan(storage: RecoveryStorage | null, next: CountPlan, expectedRaw: string | null) {
  const current = readCountPlan(storage, next.actorUserId, next.scope);
  if (current.raw !== expectedRaw || current.plan && current.plan.currentIndex !== current.plan.slices.length) throw new Error("count_plan_unresolved");
  if (current.raw !== null) {
    const archive = `${current.key}:archive:${current.plan!.slices[0]?.beginOperationKey ?? current.plan!.observedAt}`;
    pruneCountPlanArchives(storage!, current.key, ARCHIVES_KEPT - 1);
    const existing = storage!.getItem(archive);
    if (existing !== null && existing !== current.raw) throw new Error("count_plan_archive_collision");
    try {
      savingRoom(storage!, current.key, () => storage!.setItem(archive, current.raw!));
      if (storage!.getItem(archive) !== current.raw) throw new Error("count_plan_archive_failed");
    } catch (error) { if (!isDeviceFull(error)) throw error; /* The copy is for reference only: the new count goes on without it. */ }
  }
  return editCountPlan(storage, next, current.raw);
}

/** Only an explicitly cleared, named begin rejection resolves an unstarted slice. */
export function resolveRejectedCountSlice(storage: RecoveryStorage | null, user: string, scope: CustodyScope,
  operationKey: string, selector: unknown, status: string) {
  if (!["stale", "conflict"].includes(status)) throw new Error("count_rejection_required");
  const current = readCountPlan(storage, user, scope); if (!current.plan) throw new Error("count_plan_missing");
  const slice = current.plan.slices.find(row => row.beginOperationKey === operationKey);
  // A plan that doesn't name the attempt was replaced after it was sent: nothing in it waits for the answer.
  if (!slice) return;
  if (JSON.stringify(slice.selector) !== JSON.stringify(selector) || slice.sessionId !== null) throw new Error("count_plan_changed");
  if (slice.status === "rejected" && current.plan.currentIndex === slice.index + 1) return;
  if (slice.index !== current.plan.currentIndex || slice.status !== "planned") throw new Error("count_plan_changed");
  saveCountPlan(storage, { ...current.plan, currentIndex: slice.index + 1,
    slices: current.plan.slices.map(row => row.index === slice.index ? { ...row, status: "rejected" } : row) }, current.raw);
}
