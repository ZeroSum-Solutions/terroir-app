import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";

import { newReference, reportFailure, safeCode, stderrSink, type FailureSink } from "./failure-report";
import { opaqueDigest } from "./opaque-digest";

/**
 * Watches the HTTP server once, from instrumentation, so no pilot route has to
 * report its own failures.
 *
 * Pilot routes catch their errors and answer 503, so Next's `onRequestError`
 * never sees them. Node publishes every request with its response object, and
 * every outgoing fetch, on diagnostics channels. That is enough to give each
 * failed pilot response a reference and to name the upstream failure behind it
 * (a refused connection, a database error code).
 *
 * A subscriber that throws becomes an uncaught exception, so each is guarded.
 */
export const REFERENCE_HEADER = "X-Terroir-Reference";

type Observed = { readonly reference: string; upstream: UpstreamError | null; reported: boolean };

/** The last upstream call that failed while the request ran. The likely cause, not a proven one. */
class UpstreamError extends Error {
  constructor(readonly code: string | null) {
    super("upstream");
    this.name = "UpstreamError";
  }
}

/** The route answered 5xx and no upstream call failed; the swallowed error is not visible here. */
class HandledFailureError extends Error {
  readonly code: string;
  constructor(status: number) {
    super("handled");
    this.name = "HandledFailureError";
    this.code = `HTTP_${status}`;
  }
}

const requests = new AsyncLocalStorage<Observed | undefined>();

function guarded(handle: (message: unknown) => void): (message: unknown) => void {
  return (message) => {
    try { handle(message); } catch { /* Watching must not break the request. */ }
  };
}

function isPilotApi(url: string | undefined): url is string {
  return url !== undefined && /^\/api\/pilot(?:[/?]|$)/.test(url);
}

/** Starts watching and returns a function that stops. Call it once per process. */
export function observePilotFailures(sink: FailureSink = stderrSink): () => void {
  const calls = new WeakMap<object, Observed>();

  const onRequest = guarded((message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const url = request.url;
    // Always entered, so a reused connection never carries the previous request's state.
    if (!isPilotApi(url)) { requests.enterWith(undefined); return; }
    const observed: Observed = { reference: newReference(), upstream: null, reported: false };
    requests.enterWith(observed);

    const writeHead = response.writeHead;
    response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
      const status = typeof args[0] === "number" ? args[0] : response.statusCode;
      try {
        if (status >= 500 && !response.headersSent) {
          response.setHeader(REFERENCE_HEADER, observed.reference);
          if (!observed.reported) {
            observed.reported = true;
            reportFailure({ route: url, operation: request.method ?? "", status, reference: observed.reference,
              error: observed.upstream ?? new HandledFailureError(status) }, sink);
          }
        }
      } catch { /* The response goes out unchanged. */ }
      return Reflect.apply(writeHead, this, args) as ServerResponse;
    } as typeof response.writeHead;
  });

  // Only `create` runs in the caller's context; later events run in the pooled
  // socket's, which can belong to another request. So the call is matched by object.
  const onCall = guarded((message) => {
    const observed = requests.getStore();
    if (observed) calls.set((message as { request: object }).request, observed);
  });
  const onCallHeaders = guarded((message) => {
    const { request, response } = message as { request: object; response: { statusCode: number; headers: Buffer[] } };
    const observed = calls.get(request);
    if (!observed || response.statusCode < 400) return;
    observed.upstream = new UpstreamError(proxyStatusCode(response.headers) ?? safeCode(`HTTP_${response.statusCode}`));
  });
  const onCallError = guarded((message) => {
    const { request, error } = message as { request: object; error: { code?: unknown } | null };
    const observed = calls.get(request);
    if (observed) observed.upstream = new UpstreamError(safeCode(error?.code));
  });

  const channels = [
    ["http.server.request.start", onRequest],
    ["undici:request:create", onCall],
    ["undici:request:headers", onCallHeaders],
    ["undici:request:error", onCallError],
  ] as const;
  for (const [name, handler] of channels) subscribe(name, handler);
  return () => { for (const [name, handler] of channels) unsubscribe(name, handler); };
}

/** PostgREST names its error in a header: `Proxy-Status: PostgREST; error=42501`. */
function proxyStatusCode(headers: readonly Buffer[]): string | null {
  for (let index = 0; index + 1 < headers.length; index += 2) {
    if (headers[index].toString("latin1").toLowerCase() !== "proxy-status") continue;
    return safeCode(/;\s*error="?([A-Za-z0-9_]+)"?/.exec(headers[index + 1].toString("latin1"))?.[1]);
  }
  return null;
}

/**
 * An error nothing caught, from Next's `onRequestError`. A failed page render
 * uses Next's digest as its reference, because that is what the error screen
 * can show; an API request keeps the reference its response header will carry.
 */
export function reportUncaught(error: unknown, request: { method: string }, context: { routePath: string }, sink: FailureSink = stderrSink): void {
  const observed = requests.getStore();
  if (observed?.reported) return;
  if (observed) observed.reported = true;
  reportFailure({ route: context.routePath, operation: request.method, error, status: 500,
    reference: observed?.reference ?? opaqueDigest(error) ?? undefined }, sink);
}
