/**
 * Takes one-time tokens out of what Sentry sends. The reset link carries its token in the address fragment, but an
 * old link has it in the query, and a report copies the address into many places: the request, its referrer, the
 * breadcrumbs, the spans. So every string is searched, wherever it sits.
 */
const NAMES = "token_hash|access_token|refresh_token";
const IN_TEXT = new RegExp(`((?:${NAMES})(?:=|%3D))[^&\\s"'#<>]+`, "gi");
const AS_KEY = new RegExp(`^(?:${NAMES})$`, "i");
const REMOVED = "[removed]";

function scrub(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === "string") return value.replace(IN_TEXT, `$1${REMOVED}`);
  if (!value || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  const fields = value as Record<string, unknown>;
  for (const key of Object.keys(fields)) {
    // Sentry's own working state, which it drops before sending. It holds live objects.
    if (key === "sdkProcessingMetadata") continue;
    fields[key] = AS_KEY.test(key) ? REMOVED : scrub(fields[key], seen);
  }
  return value;
}

/** A request body can hold a password or a token under any name, so it never leaves. */
function scrubEvent<T extends { request?: { data?: unknown } }>(event: T): T {
  if (event.request) delete event.request.data;
  return scrub(event, new WeakSet()) as T;
}

/** Spread into every `Sentry.init`. */
export const REPORT_SCRUBBERS = {
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubEvent,
  beforeSendLog: <T extends object>(log: T): T => scrub(log, new WeakSet()) as T,
};
