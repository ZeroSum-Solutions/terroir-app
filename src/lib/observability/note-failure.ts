import type { FailureCode } from "./failure-codes";
import { connectNotes } from "./shared-failure";

/** Why the current request is about to answer 503, as the code that answers it knows it. */
export type NotedFailure = Readonly<{
  error: unknown;
  code: FailureCode | null;
  /** The upstream failure known when the error was noted. What later clean-up calls do cannot change it. */
  upstream: Upstream | null;
}>;

/** An outbound call that failed while the request ran. The likely cause, not a proven one. */
export type Upstream = Readonly<{ error: Error & { readonly code: string | null }; rank: number; at: number }>;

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
 * Note before any clean-up call: the failed upstream call is remembered with the
 * error, and noting the same error again further out keeps the first memory.
 *
 * Only the error's class name and a known code are ever recorded. This never
 * throws, does nothing when no observer runs, and imports nothing from Node.
 */
export function noteFailure(error: unknown, code: FailureCode | null = null): void {
  try {
    const store = (globalThis as { [REQUEST_STORE]?: { getStore(): { noted: NotedFailure | null; upstream: Upstream | null } | undefined } })[REQUEST_STORE];
    const observed = store?.getStore();
    if (!observed) return;
    const earlier = error !== null && error !== undefined && observed.noted?.error === error ? observed.noted : null;
    observed.noted = { error, code: code ?? earlier?.code ?? null, upstream: earlier ? earlier.upstream : observed.upstream };
  } catch { /* Noting must not change the answer. */ }
}

// Shared scope code in the same route bundle notes through this function.
connectNotes(noteFailure);
