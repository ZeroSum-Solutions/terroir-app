import { TurnTimedOut } from "@/domains/agents/conversation/ports";

/**
 * How long one turn may take, from before it is begun. The whole answer, with
 * every bounded step after the deadline, must end before the turn could be
 * begun again (STALE_PENDING_MS, 120 seconds), or two attempts could run at
 * once. The longest path is TURN_DEADLINE_MS + WRITE_LIMIT_MS +
 * LOOKUP_LIMIT_MS + STORE_LIMIT_MS.
 */
export const TURN_DEADLINE_MS = 60_000;
/** For a proposal write that began just before the deadline: it may have been saved, so it is waited for. */
export const WRITE_LIMIT_MS = 15_000;
/** For looking up a proposal that may exist. */
export const LOOKUP_LIMIT_MS = 5_000;
/** For one conversation-store call that no deadline covers. */
export const STORE_LIMIT_MS = 10_000;

export type TurnDeadline = Readonly<{
  /** Aborts on the person's Stop with its reason, or at the deadline with `TurnTimedOut`, whichever comes first. */
  signal: AbortSignal;
  clear(): void;
}>;

export function startDeadline(stop: AbortSignal, ms: number): TurnDeadline {
  const controller = new AbortController();
  const onStop = () => controller.abort(stop.reason);
  if (stop.aborted) onStop();
  else stop.addEventListener("abort", onStop, { once: true });
  const timer = setTimeout(() => controller.abort(new TurnTimedOut()), ms);
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
      stop.removeEventListener("abort", onStop);
    },
  };
}

/** Waits at most `ms` for `work`. After that it rejects with what `late` makes, and the work's own outcome is ignored. */
export async function within<T>(ms: number, work: () => Promise<T>, late: () => Error): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work(),
      new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(late()), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
