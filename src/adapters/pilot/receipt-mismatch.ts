/**
 * The database answered a save, but its receipt is not for the request that was
 * sent. Whether the save happened is not known, so routes answer 503 and the
 * screen keeps the entry as "not confirmed". The message stays the caller's own
 * "uncertain" code; the name and `code` set it apart from a failed database call.
 */
export class ReceiptMismatchError extends Error {
  readonly code = "RECEIPT_MISMATCH";
  constructor(message: string) {
    super(message);
    this.name = "ReceiptMismatchError";
  }
}
