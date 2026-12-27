/**
 * Error class names a record may carry. A name is only text on the error, so it
 * is matched whole against this list; any other name is recorded as `Error`.
 * Add a class here when its name would help explain a failure.
 */
const ERROR_NAMES: ReadonlySet<string> = new Set([
  // JavaScript, the web platform and Node's fetch.
  "Error", "AggregateError", "EvalError", "RangeError", "ReferenceError", "SyntaxError", "TypeError", "URIError",
  "AbortError", "DataCloneError", "InvalidStateError", "NotSupportedError", "OperationError", "TimeoutError",
  "BodyTimeoutError", "ConnectTimeoutError", "HeadersOverflowError", "HeadersTimeoutError", "RequestAbortedError",
  "ResponseContentLengthMismatchError", "SocketError",
  // Validation, sign-in, database and storage clients.
  "ZodError", "AuthApiError", "AuthError", "AuthInvalidCredentialsError", "AuthInvalidJwtError",
  "AuthInvalidTokenResponseError", "AuthRetryableFetchError", "AuthSessionMissingError", "AuthUnknownError",
  "AuthWeakPasswordError", "PostgrestError", "StorageApiError", "StorageError", "StorageUnknownError",
  // The observer's own.
  "HandledFailureError", "UpstreamError",
  // The pilot's domains, adapters and routes.
  "AgentContextSourceError", "BottleHistoryUnavailable", "BottleReadUnavailable", "CatalogReadUnavailable", "ConversationRefusal",
  "ConversationStoreFault", "CustodyContractError", "LastCountError", "OpenBottleAgeError", "PeopleUnavailable", "PhysicalLedgerError", "PilotBodyError", "PosImportAlreadyMapped",
  "ProposalAdapterError", "ProposalError", "ProposalOnlyTransportError", "ProviderTransportError",
  "PurchasingHistoryError", "PurchasingReadError",
  "ReceiptCostUnavailable", "ReceiptMismatchError", "ReceivingAdapterError", "ReceivingError", "ReconciliationError", "ReconciliationReadError",
  "ScriptExhaustedError", "SetupInputError", "SetupRefusal", "SetupUnavailable", "StockCursorError", "StockTooLargeError",
  "SupabaseStorageError", "ToolRefusal", "UnknownTurnRefError", "UnseenBottleUnavailable",
]);

export function knownErrorName(name: unknown): string {
  return typeof name === "string" && ERROR_NAMES.has(name) ? name : "Error";
}
