import type { CanonicalJson } from "./canonical-json";
import type { PilotScope } from "./types";

/**
 * The ledger surface an adapter running as `authenticated` can actually reach.
 *
 * `supabase/migrations/0153_stock_ledger.sql` revokes everything on
 * `stock_operations` from every API role (line 712) and grants SELECT only on
 * the receipt/movement/posting/balance tables and the two views (lines
 * 716-718); `stock_operations` is absent from that grant and carries RLS with no
 * policy. The domain therefore cannot look an operation up by key, and does not
 * try to: `public.pilot_commit_receipt` performs replay and conflict detection
 * itself (lines 565-571) and mints every identifier and timestamp inside the
 * transaction. This port is shaped as that RPC's signature, not as a set of
 * rows to insert.
 *
 * Concurrency is the database's: the RPC takes `for update` locks on the grant,
 * tenant, venue, accounts and balances, and `stock_operations` carries a unique
 * index on (owner_tenant_id, venue_id, operation_key). Two calls with the same
 * key cannot both write; two calls with different keys both write and the
 * balance accumulates. There is no client-side expected-version check, and this
 * port must not invent one.
 */

export type OperationKind = "receive" | "reverse" | "replace";

/**
 * `stock_operations.result`, as the RPC builds it (0153 lines 626-629):
 * version, operation_id, operation_key, kind, receipt_id, reversed_receipt_id,
 * event_ids and committed_at.
 */
export type OperationResult = {
  version: 1;
  operationId: string;
  operationKey: string;
  kind: OperationKind;
  receiptId: string | null;
  reversedReceiptId: string | null;
  eventIds: string[];
  committedAt: string;
};

/** One `pilot_commit_receipt(p_business_id, p_venue_id, p_operation_key, p_command)` call. */
export type CommitRequest = {
  businessId: string;
  venueId: string;
  operationKey: string;
  /** The normalized command object, exactly as the RPC expects `p_command`. */
  command: CanonicalJson;
  /**
   * sha256 of the canonical payload the ledger will bind. The database computes
   * its own and compares (0153 lines 565-571); this copy exists so a double, or
   * an adapter that caches, can reproduce that comparison rather than guess.
   */
  payloadSha256: string;
};

/**
 * What the RPC did.
 *
 * There is no replay variant, because no authenticated caller can derive one.
 * A replay returns the stored `old_op.result` (0153 line 571) and that jsonb
 * (line 626) carries no marker separating it from a fresh commit, while
 * `stock_operations` — the only place the distinction is recorded — is revoked
 * from every API role (line 712). `committed` therefore means idempotent
 * success: the same result object whether this call wrote it or an earlier one
 * did. `conflict` is the RPC's STOCK_OPERATION_CONFLICT (line 569) reported as
 * a value rather than a throw, so the caller must handle it.
 */
export type CommitOutcome =
  | { status: "committed"; result: OperationResult }
  | { status: "conflict" };

/**
 * The commanded package as the approved-catalog projection reports it.
 *
 * Read from `pilot_v1_approved_catalog`, the same projection the pilot catalog
 * route reads and one of the few relations `authenticated` may SELECT. The
 * custody location and stock accounts are NOT part of this: the RPC creates and
 * resolves them itself (0153 lines 604-616), and `custody_locations` rows are
 * only readable through their own policy.
 */
export type ReceiveTarget = {
  approvalId: string;
  packageId: string;
  /** `pilot_packages.volume_ml`, the volume the ledger will store. */
  packageVolumeMl: number;
};

/** One entry of a receive movement, as the readable posting tables report it. */
export type ReversalPosting = {
  lotId: string;
  accountId: string;
  /** `stock_accounts.kind`; `external_receipt` accounts have no custody location. */
  accountKind: "available_sealed" | "quarantine" | "external_receipt";
  quantityDelta: number;
};

/**
 * The committed receive movement a correction compensates, read from
 * `stock_movements`, `stock_postings`, `stock_accounts` and `stock_balances` —
 * all granted to `authenticated` at 0153 lines 716-718.
 */
export type ReceiveEventView = {
  movementId: string;
  receiptId: string;
  businessId: string;
  venueId: string;
  /** True once some movement already reverses this one. */
  reversed: boolean;
  postings: ReversalPosting[];
  /**
   * Current `stock_balances` rows for the postings above. The RPC's precheck
   * joins `custody_locations`, so only accounts that have one — everything but
   * `external_receipt` — are required to be present (0153 lines 617-623).
   */
  balances: {
    lotId: string;
    accountId: string;
    quantity: number;
  }[];
};

export type StockLedgerPort = {
  /** Approved-catalog lookup for the commanded package; null when unapproved. */
  resolveReceiveTarget(scope: PilotScope, packageId: string): Promise<ReceiveTarget | null>;
  /** The receive movement to compensate; null when not visible in this scope. */
  findReceiveEvent(scope: PilotScope, receiptId: string): Promise<ReceiveEventView | null>;
  /** One `pilot_commit_receipt` call. Receive and reverse share it, as 0153 does. */
  commitReceipt(request: CommitRequest): Promise<CommitOutcome>;
};

/** Correction uses the same single RPC; the alias documents the intent. */
export type CorrectionLedgerPort = StockLedgerPort;
