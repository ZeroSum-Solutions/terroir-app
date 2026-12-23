import { AsyncLocalStorage } from "node:async_hooks";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { IncomingMessage, ServerResponse } from "node:http";

import { classifyPilotRoute } from "@/lib/pilot/route-policy";

import { safeCode } from "./failure-codes";
import { newReference, reportFailure, safeErrorCode, safeErrorName, stderrSink, type Failure, type FailureSink } from "./failure-report";
import { REQUEST_STORE, type NotedFailure, type Upstream } from "./note-failure";
import { opaqueDigest } from "./opaque-digest";

/**
 * Watches the HTTP server once, from instrumentation, so no pilot route has to
 * report its own failures. A route only passes on what it caught (`noteFailure`).
 *
 * Pilot routes catch their errors and answer 503, so Next's `onRequestError`
 * never sees them. Node publishes every request with its response object, and
 * every outgoing fetch, on diagnostics channels. That is enough to give each
 * failed pilot response a reference. The record names the error the route
 * noted, and otherwise the upstream call that failed (a refused connection, a
 * database error code).
 *
 * Known limit: Node accepts connections slightly before Next runs `register()`.
 * A request that arrives in that window and fails gets no reference and no
 * record. The health check holds traffic back until the server has answered.
 *
 * A subscriber that throws becomes an uncaught exception, so each is guarded.
 */
export const REFERENCE_HEADER = "X-Terroir-Reference";

type Observed = {
  readonly reference: string;
  noted: NotedFailure | null;
  upstream: Upstream | null;
  reported: boolean;
};

/** Which failure is the likelier cause when calls overlap: no answer, then a server error, then a refusal. */
const RANK = { refusal: 1, server: 2, transport: 3 } as const;

class UpstreamError extends Error {
  constructor(readonly code: string | null) {
    super("upstream");
    this.name = "UpstreamError";
  }
}

/** The route answered 5xx with no error behind it, or did not note the one it caught. */
class HandledFailureError extends Error {
  readonly code: string;
  constructor(code: string) {
    super("handled");
    this.name = "HandledFailureError";
    this.code = code;
  }
}

const ACTIVE = Symbol.for("terroir.observability.stop");
/** Shared by every bundle in the process: `noteFailure` runs in the routes' bundles. */
const shared = globalThis as { [REQUEST_STORE]?: AsyncLocalStorage<Observed | undefined>; [ACTIVE]?: () => void };
const requests = shared[REQUEST_STORE] ??= new AsyncLocalStorage<Observed | undefined>();

/** A mistake in the code, not a wrapper around a failed call, so no upstream code is added to it. */
const CODE_FAULTS: ReadonlySet<string> = new Set(["TypeError", "ReferenceError", "RangeError", "SyntaxError"]);

/** The cause the route noted, then the upstream failure, then only the status. */
function cause(observed: Observed, status: number): Pick<Failure, "error" | "fallbackCode"> {
  const { noted } = observed;
  const error = noted?.error ?? null;
  if (error === null) {
    const upstream = noted?.upstream ?? observed.upstream;
    return { error: noted?.code ? new HandledFailureError(noted.code) : upstream?.error ?? new HandledFailureError(`HTTP_${status}`) };
  }
  // Only the calls made before the note can explain the error; later ones are clean-up.
  return { error, fallbackCode: upstreamCode(error, noted?.upstream ?? null) ?? noted?.code };
}

function upstreamCode(error: unknown, upstream: Upstream | null): string | null {
  try { return CODE_FAULTS.has(safeErrorName(error)) ? null : upstream?.error.code ?? null; } catch { return null; }
}

/** The known route this address belongs to, so an odd address is never logged as typed. */
function pilotRoute(url: string, method: string): string {
  const path = url.split(/[?#]/, 1)[0];
  return classifyPilotRoute(path, method) === "candidate-api" ? path : "/api/pilot/unknown";
}

function guarded(handle: (message: unknown) => void): (message: unknown) => void {
  return (message) => {
    try { handle(message); } catch { /* Watching must not break the request. */ }
  };
}

function isPilotApi(url: string | undefined): url is string {
  return url !== undefined && /^\/api\/pilot(?:[/?]|$)/.test(url);
}

/** Starts watching and returns a function that stops. Starting again replaces the earlier watcher. */
export function observePilotFailures(sink: FailureSink = stderrSink): () => void {
  shared[ACTIVE]?.();
  const calls = new WeakMap<object, { observed: Observed; startedAt: number }>();
  let clock = 0;

  const onRequest = guarded((message) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse };
    const url = request.url;
    // Always entered, so a reused connection never carries the previous request's state.
    if (!isPilotApi(url)) { requests.enterWith(undefined); return; }
    const observed: Observed = { reference: newReference(), noted: null, upstream: null, reported: false };
    requests.enterWith(observed);

    const writeHead = response.writeHead;
    response.writeHead = function (this: ServerResponse, ...args: unknown[]) {
      const status = typeof args[0] === "number" ? args[0] : response.statusCode;
      try {
        if (status >= 500 && !response.headersSent) {
          response.setHeader(REFERENCE_HEADER, observed.reference);
          if (!observed.reported) {
            observed.reported = true;
            const operation = request.method ?? "";
            reportFailure({ route: pilotRoute(url, operation), operation, status, reference: observed.reference,
              ...cause(observed, status) }, sink);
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
    if (observed) calls.set((message as { request: object }).request, { observed, startedAt: clock += 1 });
  });
  const failed = (observed: Observed, rank: number, code: string | null) => {
    if (observed.upstream && observed.upstream.rank > rank) return;
    observed.upstream = { error: new UpstreamError(code), rank, at: clock += 1 };
  };
  const onCallHeaders = guarded((message) => {
    const { request, response } = message as { request: object; response: { statusCode: number; headers: Buffer[] } };
    const call = calls.get(request);
    if (!call) return;
    if (response.statusCode >= 400) {
      failed(call.observed, response.statusCode >= 500 ? RANK.server : RANK.refusal,
        proxyStatusCode(response.headers) ?? safeCode(`HTTP_${response.statusCode}`));
    } else if (call.observed.upstream && call.startedAt > call.observed.upstream.at) {
      // Started after the failure and worked: the request got past it, as a retry does.
      // A call that ran alongside the failure proves nothing about it.
      call.observed.upstream = null;
    }
  });
  const onCallError = guarded((message) => {
    const { request, error } = message as { request: object; error: unknown };
    const call = calls.get(request);
    if (call) failed(call.observed, RANK.transport, safeErrorCode(error));
  });

  const channels = [
    ["http.server.request.start", onRequest],
    ["undici:request:create", onCall],
    ["undici:request:headers", onCallHeaders],
    ["undici:request:error", onCallError],
  ] as const;
  for (const [name, handler] of channels) subscribe(name, handler);
  const stop = () => {
    for (const [name, handler] of channels) unsubscribe(name, handler);
    if (shared[ACTIVE] === stop) delete shared[ACTIVE];
  };
  shared[ACTIVE] = stop;
  return stop;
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
