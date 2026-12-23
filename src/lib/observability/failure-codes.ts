/**
 * Fixed codes a 503 answer can name when no error object does. Add a code here
 * before passing it to `noteFailure`; anything else is recorded without a code.
 */
export const FAILURE_CODES = [
  "ASSISTANT_CONTEXT_MISMATCH", "ASSISTANT_NOT_CONFIGURED", "AUTH_NOT_CONFIGURED",
  "CATALOG_CURSOR_STALLED", "CATALOG_TOO_LARGE", "PERSONAL_SCOPE_AMBIGUOUS",
  "PHYSICAL_UNAVAILABLE", "RECEIPT_MISMATCH", "SCOPE_AMBIGUOUS", "SCOPE_READ_INCOMPLETE",
  "UPSTREAM_ABORTED", "UPSTREAM_TIMEOUT",
  /** An answer or a stored row that did not match its schema. */
  "DATA_SHAPE_INVALID",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/** Codes the pilot's own error classes and database functions raise on purpose. */
const DOMAIN_CODES = [
  "AGENT_CONVERSATION_INVALID", "AGENT_CONVERSATION_UNAVAILABLE", "AGENT_TURN_CLOSED",
  "PHYSICAL_RECEIPT_MISMATCH",
  "RECONCILIATION_CURSOR_INVALID", "RECONCILIATION_LIMIT_EXCEEDED",
  "RECONCILIATION_READ_UNAVAILABLE", "RECONCILIATION_SCOPE_MISMATCH",
  "STOCK_ACCOUNT_UNAVAILABLE", "STOCK_ALREADY_REVERSED", "STOCK_APPROVAL_UNAVAILABLE", "STOCK_AUTH_REQUIRED",
  "STOCK_BALANCE_MISSING_OR_DRIFT", "STOCK_COMMAND_INVALID", "STOCK_HISTORY_IMMUTABLE",
  "STOCK_LOCATION_UNAVAILABLE", "STOCK_OPERATION_CONFLICT", "STOCK_PERMISSION_DENIED",
  "STOCK_RECEIPT_UNAVAILABLE", "STOCK_REVERSAL_UNAVAILABLE",
] as const;

/** Connection and file errors Node raises, by exact name. */
const NODE_CODES = [
  "EACCES", "EADDRINUSE", "EADDRNOTAVAIL", "EAI_AGAIN", "ECONNABORTED", "ECONNREFUSED", "ECONNRESET", "EHOSTDOWN",
  "EHOSTUNREACH", "EIO", "EMFILE", "ENETDOWN", "ENETUNREACH", "ENFILE", "ENOENT", "ENOMEM", "ENOSPC", "ENOTFOUND",
  "EPERM", "EPIPE", "EPROTO", "ETIMEDOUT", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UND_ERR_ABORTED", "UND_ERR_BODY_TIMEOUT", "UND_ERR_CLOSED", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_DESTROYED",
  "UND_ERR_HEADERS_OVERFLOW", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_INFO", "UND_ERR_INVALID_ARG",
  "UND_ERR_REQ_CONTENT_LENGTH_MISMATCH", "UND_ERR_RES_CONTENT_LENGTH_MISMATCH", "UND_ERR_RESPONSE", "UND_ERR_SOCKET",
  "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_INVALID_STATE", "ERR_INVALID_URL", "ERR_MODULE_NOT_FOUND",
  "ERR_STREAM_PREMATURE_CLOSE", "ERR_TLS_CERT_ALTNAME_INVALID",
] as const;

const KNOWN: ReadonlySet<string> = new Set([...FAILURE_CODES, ...DOMAIN_CODES, ...NODE_CODES]);

/** PostgreSQL error classes, so an arbitrary five-digit number is not taken for a code. */
const SQLSTATE = /^(?:0[0-389ABFLPZ]|10|2[0-8BDF]|3[489BDF]|4[024]|5[34578]|72|F0|HV|P0|XX)[0-9A-Z]{3}$/;

/**
 * A code that is safe to log: one from the lists above, or a PostgREST,
 * PostgreSQL or HTTP failure code. A value that only looks like a code is not.
 */
export function safeCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  // Some pilot error classes spell their codes in lower case.
  const listed = code.toUpperCase();
  if (KNOWN.has(listed)) return listed;
  return /^PGRST(?:\d{1,3}|X\d{2})$/.test(code) || /^HTTP_[45]\d{2}$/.test(code) || SQLSTATE.test(code) ? code : null;
}
