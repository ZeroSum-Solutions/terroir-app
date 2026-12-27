import { posKey, type PosRecovery } from "./recovery";

/** One turn at the stored sales record, across every tab of this browser. Null where the browser has no locks. */
export type PosLocks = Pick<LockManager, "request">;
export const posLocks = (): PosLocks | null => globalThis.navigator?.locks ?? null;

/**
 * Runs one read-and-write step on the stored record while no other tab can run
 * one, then hands on its result. Every write goes through here. A step never
 * waits for anything, so a turn is over at once. Without locks the step runs
 * straight away, as each write checks what it read; only setting a record aside,
 * which removes one, is refused then.
 */
export function withPosTurn<T>(actorUserId: string, scope: PosRecovery["scope"], step: () => T, done: (result: T) => void, failed: () => void, locks = posLocks()): void {
  if (!locks) { done(step()); return; }
  locks.request(posKey(actorUserId, scope), () => step()).then(done, failed);
}
