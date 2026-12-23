import { custodyId, custodyScopeSchema, type CustodyScope } from "./contract";
import type { RecoveryStorage } from "./physical-recovery";

export function countPlanKey(user: string, scope: CustodyScope) {
  const actor = custodyId.parse(user); const context = custodyScopeSchema.parse(scope);
  return `terroir:count-plan:v1:${actor}:${context.actorId}:${context.tenantId}:${context.venueId}`;
}
/** Keys on this device that start with `prefix`. Empty when the storage can't list its keys. */
export function storedKeys(storage: RecoveryStorage, prefix: string): string[] {
  const { length, key } = storage as Partial<Storage>;
  if (typeof length !== "number" || typeof key !== "function") return [];
  return Array.from({ length }, (_, at) => key.call(storage, at)).filter((name): name is string => name?.startsWith(prefix) ?? false);
}
export const planArchivePrefix = (planKey: string) => `${planKey}:archive:`;

/** The browser has no room left on this device, whatever the page wanted to save. */
export function isDeviceFull(error: unknown): boolean {
  return typeof error === "object" && error !== null && "name" in error && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");
}
/**
 * Finished plans are only kept for reference, so on a full device they go before something a count needs is refused.
 * Every write a count depends on goes through here. Still full after that: the browser's own error is thrown.
 */
export function savingRoom<T>(storage: RecoveryStorage, user: string, scope: CustodyScope, write: () => T): T {
  try { return write(); }
  catch (error) {
    if (!isDeviceFull(error)) throw error;
    for (const name of storedKeys(storage, planArchivePrefix(countPlanKey(user, scope)))) storage.removeItem(name);
    return write();
  }
}
