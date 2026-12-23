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
  return limitRead((signal) => fetch(url, { ...rest, signal }), caller, limitMs);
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
