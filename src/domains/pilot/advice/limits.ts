/** The most recorded facts about one wine that a request for advice names. A wine keeps every fact it has, however many. */
export const ADVICE_RECORD_LIMIT = 100;
/** The most wines Discover lists, and the most recorded facts it reads for them. */
export const DISCOVER_WINE_LIMIT = 1000;
export const DISCOVER_FACT_LIMIT = 10_000;
/**
 * The longest advice request the contract allows: 8 wines, each with 100 ids and a label of 12,300 characters
 * (at most 14,300 bytes once it is quoted inside JSON), and 500 characters of request text.
 */
export const ADVICE_BODY_BYTES = 160_000;

/** The stock or its facts are past what one read returns. Trying again can't help. */
export class DiscoverTooLargeError extends Error {
  constructor() { super("discover_too_large"); this.name = "DiscoverTooLargeError"; }
}
/** A 403 because someone else signed in, or another place was chosen. They may well have access of their own. */
export const DISCOVER_CHANGED_MESSAGE = "Return to the original account and workspace.";
export const DISCOVER_TOO_LARGE_MESSAGE = "This place has more wines or recorded facts than Discover can show at once. The stock itself is not affected, and trying again won’t help.";

/** The member can't see this stock now. The database shows them no rows, which is no empty stock. */
export class DiscoverAccessError extends Error {
  constructor() { super("discover_no_access"); this.name = "DiscoverAccessError"; }
}
export const DISCOVER_NO_ACCESS_MESSAGE = "You don’t have access to the stock here now. Ask an owner of this place if you need it.";
