/**
 * Fixed codes a 503 answer can name when no error object does. Add a code here
 * before passing it to `noteFailure`; anything else is recorded without a code.
 */
export const FAILURE_CODES = [
  "ASSISTANT_CONTEXT_MISMATCH", "ASSISTANT_NOT_CONFIGURED", "AUTH_NOT_CONFIGURED",
  "CATALOG_CURSOR_STALLED", "CATALOG_TOO_LARGE", "CHECK_SESSION_LEFT_OPEN", "PERSONAL_SCOPE_AMBIGUOUS",
  "OTHER_SESSIONS_LEFT_OPEN",
  "PHYSICAL_UNAVAILABLE", "RECEIPT_MISMATCH", "RECOVERY_SESSION_LEFT_OPEN", "SCOPE_AMBIGUOUS", "SCOPE_READ_INCOMPLETE",
  "UPSTREAM_ABORTED", "UPSTREAM_TIMEOUT",
  /** An answer or a stored row that did not match its schema. */
  "DATA_SHAPE_INVALID",
  /** A consumer route that its lane has not connected yet (`src/lib/pilot/not-ready.ts`). */
  "NOT_READY",
  /** The server has no secret to sign an age answer with, or no key to call the `public_*` functions with. */
  "AGE_CHECK_NOT_CONFIGURED", "PUBLIC_READ_NOT_CONFIGURED",
] as const;
export type FailureCode = (typeof FAILURE_CODES)[number];

/** Codes the pilot's own error classes and database functions raise on purpose. */
const DOMAIN_CODES = [
  "AGENT_CONVERSATION_INVALID", "AGENT_CONVERSATION_UNAVAILABLE", "AGENT_TURN_CLOSED",
  "PHYSICAL_RECEIPT_MISMATCH",
  // Purchasing: the reads, then the figures added up from them.
  "READ_UNAVAILABLE", "SCOPE_MISMATCH", "CURSOR_INVALID", "ROW_LIMIT", "RECORDS_CHANGED",
  "EVENT_VOLUME_INVALID", "FACTS_INCONSISTENT", "UNDO_INVALID", "COST_INVALID",
  "RECONCILIATION_CURSOR_INVALID", "RECONCILIATION_LIMIT_EXCEEDED",
  "RECONCILIATION_READ_UNAVAILABLE", "RECONCILIATION_SCOPE_MISMATCH",
  "STOCK_ACCOUNT_UNAVAILABLE", "STOCK_ALREADY_REVERSED", "STOCK_APPROVAL_UNAVAILABLE", "STOCK_AUTH_REQUIRED",
  "STOCK_BALANCE_MISSING_OR_DRIFT", "STOCK_COMMAND_INVALID", "STOCK_HISTORY_IMMUTABLE",
  "STOCK_LOCATION_UNAVAILABLE", "STOCK_OPERATION_CONFLICT", "STOCK_PERMISSION_DENIED",
  "STOCK_RECEIPT_UNAVAILABLE", "STOCK_REVERSAL_UNAVAILABLE",
] as const;

/** Codes of Supabase Auth that point at its settings or at a request it should have taken. */
const AUTH_CODES = [
  "BAD_JSON", "BAD_JWT", "CAPTCHA_FAILED", "CONFLICT", "CURRENT_PASSWORD_INVALID", "CURRENT_PASSWORD_REQUIRED",
  "EMAIL_ADDRESS_INVALID", "EMAIL_ADDRESS_NOT_AUTHORIZED", "EMAIL_NOT_CONFIRMED", "EMAIL_PROVIDER_DISABLED", "HOOK_TIMEOUT", "HOOK_TIMEOUT_AFTER_RETRY", "INSUFFICIENT_AAL",
  "NO_AUTHORIZATION", "OTP_DISABLED", "OVER_EMAIL_SEND_RATE_LIMIT", "OVER_REQUEST_RATE_LIMIT", "REAUTHENTICATION_NEEDED", "REAUTHENTICATION_NOT_VALID", "REQUEST_TIMEOUT",
  "UNEXPECTED_FAILURE", "USER_SSO_MANAGED", "VALIDATION_FAILED",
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

const KNOWN: ReadonlySet<string> = new Set([...FAILURE_CODES, ...DOMAIN_CODES, ...AUTH_CODES, ...NODE_CODES]);

/**
 * PostgreSQL codes by exact value: the ones the pilot's functions raise and the
 * ones a query, a lock or a failing server produces. `PT409` is PostgREST's.
 */
const SQLSTATES: ReadonlySet<string> = new Set([
  // Connection and transaction state.
  "08000", "08001", "08003", "08004", "08006", "08007", "08P01", "0A000", "25000", "25001", "25006", "25P01", "25P02", "25P03",
  "28000", "28P01", "3D000", "3F000",
  // Data and constraints.
  "21000", "22000", "22001", "22003", "22004", "22007", "22008", "22012", "22021", "22023", "22P02", "22P05",
  "23000", "23001", "23502", "23503", "23505", "23514", "23P01",
  // Concurrency, then syntax, access and missing objects.
  "40000", "40001", "40002", "40003", "40P01", "55000", "55006", "55P03",
  "42501", "42601", "42602", "42702", "42703", "42704", "42725", "42803", "42804", "42809", "42846", "42883", "42P01", "42P02", "42P10", "42P17",
  // Limits, shutdown, system and internal faults.
  "53000", "53100", "53200", "53300", "53400", "54000", "54001", "54011", "54023",
  "57000", "57014", "57P01", "57P02", "57P03", "57P04", "57P05", "58000", "58030", "58P01", "XX000", "XX001", "XX002",
  // Raised by functions.
  "P0001", "P0002", "P0003", "P0004", "P0005", "P0006", "P0007", "PT409",
]);

/**
 * A code that is safe to log: one from the lists above, or a PostgREST,
 * PostgreSQL or HTTP failure code. A value that only looks like a code is not.
 */
export function safeCode(code: unknown): string | null {
  if (typeof code !== "string") return null;
  // Some pilot error classes spell their codes in lower case.
  const listed = code.toUpperCase();
  if (KNOWN.has(listed)) return listed;
  return /^PGRST(?:\d{1,3}|X\d{2})$/.test(code) || /^HTTP_[45]\d{2}$/.test(code) || SQLSTATES.has(code) ? code : null;
}
