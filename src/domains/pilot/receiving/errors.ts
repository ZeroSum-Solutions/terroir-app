/**
 * The ledger's error vocabulary, reproduced for the domain layer.
 *
 * Codes and SQLSTATEs are taken verbatim from `public.pilot_commit_receipt`
 * and the `stock_internal` integrity checks in
 * `supabase/migrations/0153_stock_ledger.sql`. The domain raises the same code
 * the database would raise for the same fault, so a rejection that never
 * reaches Postgres is indistinguishable, to the caller, from one that does.
 */
export const RECEIVING_ERROR_SQLSTATE = {
  /** Malformed command, quantity, unit, currency or overflow. */
  STOCK_COMMAND_INVALID: "22023",
  /** Missing, withdrawn or out-of-window catalog approval. */
  STOCK_APPROVAL_UNAVAILABLE: "22023",
  /** A new cost in another currency than the venue's own (0185). */
  STOCK_CURRENCY_MISMATCH: "22023",
  /** The referenced receipt is not visible in the commanded scope. */
  STOCK_RECEIPT_UNAVAILABLE: "22023",
  /** The original receive movement cannot be reversed as it stands. */
  STOCK_REVERSAL_UNAVAILABLE: "22023",
  /** No covering, unrevoked grant carries the required capability. */
  STOCK_PERMISSION_DENIED: "42501",
  /** Same operation key, different canonical payload. */
  STOCK_OPERATION_CONFLICT: "23505",
  /** The target receive movement already has a reversal. */
  STOCK_ALREADY_REVERSED: "23505",
  /** A balance row is absent or disagrees with its postings. */
  STOCK_BALANCE_MISSING_OR_DRIFT: "23514",
  /** History rows are append-only. */
  STOCK_HISTORY_IMMUTABLE: "23514",
} as const;

export type ReceivingErrorCode = keyof typeof RECEIVING_ERROR_SQLSTATE;

/**
 * A domain rejection carrying the ledger's code. The message is deliberately
 * the code itself: denial paths must not describe what exists.
 */
export class ReceivingError extends Error {
  readonly code: ReceivingErrorCode;
  readonly sqlState: string;

  constructor(code: ReceivingErrorCode, options?: { cause?: unknown }) {
    super(code);
    this.name = "ReceivingError";
    this.code = code;
    this.sqlState = RECEIVING_ERROR_SQLSTATE[code];
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

export function isReceivingError(value: unknown): value is ReceivingError {
  return value instanceof ReceivingError;
}
