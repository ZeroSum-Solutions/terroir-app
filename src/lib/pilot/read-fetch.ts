/**
 * One read with a time limit, for the pilot screens. Weak cellar Wi-Fi can leave a request open
 * for minutes; after the limit the read fails, so the screen shows its own "try again" state.
 *
 * Reads only. A write must never be cut short here: it may already have been recorded, and each
 * write has its own check-and-send-again recovery. So the type takes no method or body, and a
 * call that passes them anyway is refused before anything is sent.
 */
export const READ_LIMIT_MS = 15_000;

/** Shown as it is by screens that print the reason a read failed. */
export const READ_TIMEOUT_MESSAGE = "This is taking too long to load. Check your connection, then try again.";

export class ReadTimeoutError extends Error {
  constructor() { super(READ_TIMEOUT_MESSAGE); this.name = "ReadTimeoutError"; }
}

export type ReadInit = Omit<RequestInit, "method" | "body"> & { method?: "GET"; body?: never };

/**
 * The limit covers the answer's body as well as its first byte: the timer is left running, because
 * stopping a read that already finished does nothing. When the caller stops the read, it fails with
 * the caller's own reason and never as a timeout.
 */
export async function readFetch(url: string, init: ReadInit = {}, limitMs = READ_LIMIT_MS): Promise<Response> {
  const { signal: caller, ...rest } = init;
  if ((rest.method ?? "GET") !== "GET" || rest.body !== undefined) throw new TypeError("readFetch only reads; send writes with fetch");
  return limitRead((signal) => fetchUnlessPaused(url, rest, signal), caller, limitMs);
}

/** While any of these is on, no read goes out. */
const pauses = new Set<symbol>();
let held: { over: Promise<void>; end: () => void } | null = null;
/** Reads that have been sent and not answered. */
const unanswered = new Set<AbortController>();

/**
 * Stops every `readFetch` that has no answer yet and holds new ones, until the returned function is called; then they
 * are sent again. Any read can renew the sign-in, and its answer would put the cookie back after a sign-out removed it.
 * The screens just keep loading, and each read's own time limit runs on.
 */
export function pauseReads(): () => void {
  const pause = Symbol();
  pauses.add(pause);
  if (held === null) {
    let end!: () => void;
    held = { over: new Promise<void>((resolve) => { end = resolve; }), end };
  }
  for (const read of unanswered) read.abort();
  return () => {
    if (!pauses.delete(pause) || pauses.size > 0) return;
    held?.end();
    held = null;
  };
}

async function fetchUnlessPaused(url: string, init: Omit<RequestInit, "signal">, signal: AbortSignal, again = true): Promise<Response> {
  for (;;) {
    if (held && !again) throw new Error("paused");
    while (held) await held.over;
    signal.throwIfAborted();
    const read = new AbortController();
    // Stays on after the answer starts, so the limit still covers the body.
    signal.addEventListener("abort", () => read.abort(signal.reason), { once: true });
    unanswered.add(read);
    try {
      return await fetch(url, { ...init, signal: read.signal });
    } catch (error) {
      // Only a pause stops the read without its caller or limit.
      if (!again || !read.signal.aborted || signal.aborted) throw error;
    } finally {
      unanswered.delete(read);
    }
  }
}

/**
 * A read whose question is too long for an address, so its route takes it as a POST. Never give it a route that changes
 * anything. It fails when someone signs out and is not sent again by itself: the screen offers that. The limit is the caller's: use it inside `limitRead`.
 */
export function readByPost(url: string, question: unknown, signal: AbortSignal): Promise<Response> {
  return fetchUnlessPaused(url, { method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(question) }, signal, false);
}

/** The same limit for a loader that makes its own request. Give it a loader that only reads. */
export async function limitRead<T>(read: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal | null, limitMs = READ_LIMIT_MS): Promise<T> {
  if (caller?.aborted) throw caller.reason;
  const controller = new AbortController();
  const stopped = new Promise<never>((_resolve, reject) => {
    const stop = (reason: unknown) => {
      clearTimeout(timer);
      caller?.removeEventListener("abort", byCaller);
      reject(reason);
      controller.abort(reason);
    };
    const byCaller = () => stop(caller?.reason);
    const timer = setTimeout(() => stop(new ReadTimeoutError()), limitMs);
    caller?.addEventListener("abort", byCaller);
  });
  return Promise.race([read(controller.signal), stopped]);
}
