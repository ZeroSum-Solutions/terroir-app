import { randomInt } from "node:crypto";

import { safeCode, type FailureCode } from "./failure-codes";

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
  /** Used only when the error and its causes carry no known code. */
  fallbackCode?: string | null;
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
      ...describeError(failure.error, failure.fallbackCode),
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

/** An error whose own fields throw when read must still leave a record. */
function describeError(error: unknown, fallbackCode: string | null = null): Pick<FailureRecord, "errorName" | "errorCode"> {
  try {
    return { errorName: safeErrorName(error), errorCode: safeErrorCode(error) ?? safeCode(fallbackCode) };
  } catch {
    return { errorName: "Error", errorCode: null };
  }
}

/** Only names shaped like an error class; anything else could be a value. */
export function safeErrorName(error: unknown): string {
  // The database client returns its error as a plain object, not as an Error.
  if (!(error instanceof Error)) return isRecord(error) && typeof error.code === "string" && typeof error.message === "string" ? "DatabaseError" : "UnknownError";
  const name: unknown = error.name;
  return typeof name === "string" && /^[A-Z][A-Za-z]{0,32}(?:Error|Exception|Fault|Refusal|Unavailable)$/.test(name) ? name : "Error";
}

/** Errors that are named by class and carry no usable code of their own. An aborted fetch has a numeric one. */
const CODE_BY_NAME: Readonly<Record<string, FailureCode>> = {
  TimeoutError: "UPSTREAM_TIMEOUT", AbortError: "UPSTREAM_ABORTED", ZodError: "DATA_SHAPE_INVALID",
};

/** The first known code on the error or its causes: "fetch failed", for one, keeps ECONNREFUSED on its cause. */
export function safeErrorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && isRecord(current); depth += 1) {
    const code = safeCode(current.code) ?? (current instanceof Error && Object.hasOwn(CODE_BY_NAME, current.name) ? CODE_BY_NAME[current.name] : null);
    if (code) return code;
    current = current.cause;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** The same sources and shape the health route reports. */
function releaseSha(): string | null {
  const candidate = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.TERROIR_RELEASE_SHA
    || process.env.RAILWAY_GIT_COMMIT_SHA || "").trim();
  return /^[a-f0-9]{7,40}$/i.test(candidate) ? candidate : null;
}
