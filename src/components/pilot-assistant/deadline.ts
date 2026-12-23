import type { AssistantApiErrorOutcome } from "./assistant-api";

/** How long looking a chat up may take. The sheet is locked meanwhile, so a connection that hangs must not hold it. */
export const READ_DEADLINE_MS = 10_000;
/** How long loading a proposal's card may take. Without it, the turn says to look on Today. */
export const CARD_DEADLINE_MS = 5_000;
/** How long ending an unfinished turn may take. The server allows itself about 35 seconds, so its own answer comes first. */
export const RECOVER_DEADLINE_MS = 45_000;
export const TOOK_TOO_LONG: AssistantApiErrorOutcome = { kind: "unavailable", message: "That took too long. Check your connection, then try again." };

/** Runs `work`, or gives `late` once `ms` have passed. Rejects only when `signal` aborts or `work` fails by itself. */
export async function withinDeadline<T>(signal: AbortSignal, ms: number, late: T, work: (within: AbortSignal) => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const controller = new AbortController();
  const stop = () => controller.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  let expired = false;
  const timer = setTimeout(() => { expired = true; controller.abort(); }, ms);
  try {
    return await work(controller.signal);
  } catch (error) {
    if (expired && !signal.aborted) return late;
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}
