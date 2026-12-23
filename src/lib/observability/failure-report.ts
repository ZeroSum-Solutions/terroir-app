import { randomInt } from "node:crypto";

/**
 * The local failure reporter: one JSON line per server failure, with a
 * reference a person can quote. No outside service receives anything.
 *
 * The line is an allowlist, built field by field. Messages, stacks, bodies,
 * query strings, emails, ids and costs are never read into it.
 */
export type FailureRecord = Readonly<{
  reference: string;
  time: string;
  release: string | null;
  route: string;
  operation: string;
  errorName: string;
  errorCode: string | null;
}>;

/** Where a record goes. The default writes to stderr; tests use the in-memory one. */
export type FailureSink = Readonly<{ write(record: FailureRecord): void }>;

export type Failure = Readonly<{
  /** A path or route template. Any segment that is not a plain route word becomes `[id]`. */
  route: string;
  /** The HTTP method. */
  operation: string;
  error: unknown;
  status: number;
  /** A reference already given to the person. Omit it to make a new one. */
  reference?: string;
}>;

export const stderrSink: FailureSink = {
  // console.error writes to stderr and, unlike a raw stream write, survives a closed pipe.
  write: (record) => console.error(JSON.stringify(record)),
};

export function memorySink(): FailureSink & { readonly records: FailureRecord[] } {
  const records: FailureRecord[] = [];
  return { records, write: (record) => { records.push(record); } };
}

/** No 0/O or 1/I/L, so a reference survives being read aloud. */
const REFERENCE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

export function newReference(): string {
  const part = () => Array.from({ length: 4 }, () => REFERENCE_ALPHABET[randomInt(REFERENCE_ALPHABET.length)]).join("");
  return `${part()}-${part()}`;
}

/**
 * Records a failure and returns its reference. An expected refusal (below 500)
 * records nothing and returns null. A broken sink never reaches the caller.
 */
export function reportFailure(failure: Failure, sink: FailureSink = stderrSink): string | null {
  if (failure.status < 500) return null;
  const reference = failure.reference ?? newReference();
  try {
    sink.write({
      reference,
      time: new Date().toISOString(),
      release: releaseSha(),
      route: routeTemplate(failure.route),
      operation: /^(?:GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(failure.operation) ? failure.operation : "OTHER",
      errorName: safeErrorName(failure.error),
      errorCode: safeErrorCode(failure.error),
    });
  } catch {
    // Reporting must not change what the person sees.
  }
  return reference;
}

/** Drops the query string and replaces everything that is not a fixed route word. */
export function routeTemplate(path: string): string {
  const segments = path.split(/[?#]/, 1)[0].split("/").filter(Boolean);
  if (segments.at(-1) === "route" || segments.at(-1) === "page") segments.pop();
  return `/${segments.slice(0, 8).map((segment) =>
    segment.length <= 24 && /^[a-z]+(?:-[a-z]+)*$/.test(segment) ? segment : "[id]").join("/")}`;
}

/** Only names shaped like an error class; anything else could be a value. */
function safeErrorName(error: unknown): string {
  if (!(error instanceof Error)) return "UnknownError";
  const name: unknown = error.name;
  return typeof name === "string" && /^[A-Z][A-Za-z]{0,32}(?:Error|Exception|Fault|Refusal|Unavailable)$/.test(name) ? name : "Error";
}

/** PostgreSQL error classes, so an arbitrary five-digit number is not taken for a code. */
const SQLSTATE = /^(?:0[0-389ABFLPZ]|10|2[0-8BDF]|3[489BDF]|4[024]|5[34578]|72|F0|HV|P0|XX)[0-9A-Z]{3}$/;

export function safeCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  // Letters and underscores only: ECONNREFUSED, UND_ERR_SOCKET, STOCK_PERMISSION_DENIED.
  const known = /^[A-Z]{2,20}(?:_[A-Z]{1,20}){0,5}$/.test(code) || /^PGRST(?:\d{1,3}|X\d{2})$/.test(code)
    || /^HTTP_[45]\d{2}$/.test(code) || SQLSTATE.test(code);
  return known ? code : null;
}

function safeErrorCode(error: unknown): string | null {
  if (!(error instanceof Error)) return null;
  const own = safeCode((error as { code?: unknown }).code);
  if (own) return own;
  // fetch reports "fetch failed" and keeps the reason, such as ECONNREFUSED, on its cause.
  return error.cause instanceof Error ? safeCode((error.cause as { code?: unknown }).code) : null;
}

/** The same sources and shape the health route reports. */
function releaseSha(): string | null {
  const candidate = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.TERROIR_RELEASE_SHA
    || process.env.RAILWAY_GIT_COMMIT_SHA || "").trim();
  return /^[a-f0-9]{7,40}$/i.test(candidate) ? candidate : null;
}
