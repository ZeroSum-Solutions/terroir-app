import type { FailureCode } from "./failure-codes";
import { connectNotes } from "./shared-failure";

/** Why the current request is about to answer 503, as the code that answers it knows it. */
export type NotedFailure = Readonly<{ error: unknown; code: FailureCode | null }>;

/**
 * Next bundles each route apart from instrumentation, so module state is not
 * shared between them. The observer keeps its request store under this key.
 */
export const REQUEST_STORE = Symbol.for("terroir.observability.requests");

/**
 * Tells the failure observer what a route caught. Call it where the 503 is
 * decided: `noteFailure(error)` in a catch, or `noteFailure(null, "A_CODE")`
 * for a branch that has no error. The last note wins, and a request that ends
 * below 500 records nothing, so a catch may note before it sorts refusals out.
 *
 * Only the error's class name and a known code are ever recorded. This never
 * throws, does nothing when no observer runs, and imports nothing from Node.
 */
export function noteFailure(error: unknown, code: FailureCode | null = null): void {
  try {
    const store = (globalThis as { [REQUEST_STORE]?: { getStore(): { noted: NotedFailure | null } | undefined } })[REQUEST_STORE];
    const observed = store?.getStore();
    if (observed) observed.noted = { error, code };
  } catch { /* Noting must not change the answer. */ }
}

// Shared scope code in the same route bundle notes through this function.
connectNotes(noteFailure);
