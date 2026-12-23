/**
 * Takes one-time tokens out of what Sentry sends. The reset link carries its token in the address fragment, but an
 * old link has it in the query, and a report copies the address into many places: the request, its referrer, the
 * breadcrumbs, the spans. So every string is searched, wherever it sits.
 */
const NAMES = "token_?hash|access_?token|refresh_?token";
/** Quotes as they are, escaped in a string of JSON, or encoded once or more often in an address. */
const QUOTE = `(?:\\\\*["']|%(?:25)*22)?`;
const IN_TEXT = new RegExp(`((?:${NAMES})${QUOTE}\\s*(?:[=:]|%(?:25)*3[AD])\\s*${QUOTE})[^&\\s"'#<>\\\\,}]+`, "gi");
const AS_KEY = new RegExp(`^(?:${NAMES})$`, "i");
const REMOVED = "[removed]";

const scrubText = (text: string): string => text.replace(IN_TEXT, `$1${REMOVED}`);

/** A copy, because parts of a report can be read-only. `copies` keeps one that contains itself finite. */
function scrub(value: unknown, copies: WeakMap<object, unknown>): unknown {
  if (typeof value === "string") return scrubText(value);
  if (!value || typeof value !== "object") return value;
  if (copies.has(value)) return copies.get(value);
  // An address or a date, as it would be sent.
  if ("toJSON" in value && typeof value.toJSON === "function") return scrub(value.toJSON(), copies);
  const copy: Record<string, unknown> = Array.isArray(value) ? [] as never : {};
  copies.set(value, copy);
  for (const [key, field] of Object.entries(value)) {
    // Sentry's own working state, which it drops before sending. It holds live objects.
    copy[key] = key === "sdkProcessingMetadata" ? field : AS_KEY.test(key) ? REMOVED : scrub(field, copies);
  }
  // A name beside its value: ["token_hash", "…"], or { name: "token_hash", value: "…" }.
  if (Array.isArray(value) && value.length === 2 && AS_KEY.test(String(value[0]))) copy[1] = REMOVED;
  if ("value" in copy && AS_KEY.test(String(copy.name ?? copy.key))) copy.value = REMOVED;
  return copy;
}

/** A request body can hold a password or a token under any name, so it never leaves. */
function scrubEvent<T extends { request?: { data?: unknown } }>(event: T): T {
  const copy = scrub(event, new WeakMap()) as T;
  if (copy.request) delete copy.request.data;
  return copy;
}

/**
 * Only the texts a breadcrumb holds itself. What else is in it can be a live object that was logged, such as a page
 * element, which must not be walked on every log line. `scrubEvent` reads it once Sentry has cut it down to send.
 */
function scrubBreadcrumb<T extends { message?: string; data?: Record<string, unknown> }>(crumb: T): T {
  const copy = { ...crumb };
  if (typeof copy.message === "string") copy.message = scrubText(copy.message);
  if (copy.data) {
    copy.data = Object.fromEntries(Object.entries(copy.data).map(([key, field]) =>
      [key, AS_KEY.test(key) ? REMOVED : typeof field === "string" ? scrubText(field) : field]));
  }
  return copy;
}

/**
 * Spread into every `Sentry.init`. `beforeSendSpan` also covers spans that are sent without a transaction. It is a plain
 * function, so Sentry does not switch to streamed spans, which would pass it by.
 */
export const REPORT_SCRUBBERS = {
  beforeSend: scrubEvent,
  beforeSendTransaction: scrubEvent,
  beforeSendSpan: <T extends object>(span: T): T => scrub(span, new WeakMap()) as T,
  beforeBreadcrumb: scrubBreadcrumb,
  beforeSendLog: <T extends object>(log: T): T => scrub(log, new WeakMap()) as T,
};
