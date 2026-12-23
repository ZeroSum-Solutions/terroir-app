import { z } from "zod";
import { receivingId } from "@/domains/pilot/receiving/review-draft";

import { ReceivingError } from "@/domains/pilot/receiving";
import type {
  CommitOutcome,
  CommitRequest,
  OperationResult,
  PilotScope,
  ReceiveEventView,
  ReceivingErrorCode,
  ReceiveTarget,
  ReversalPosting,
  StockLedgerPort,
} from "@/domains/pilot/receiving";
import {
  ReceivingAdapterError,
  readApprovedCatalog,
  type ReceivingDb,
} from "@/adapters/pilot/receiving-catalog";

/**
 * `StockLedgerPort` over `public.pilot_commit_receipt` and the tables 0153
 * grants `authenticated` (lines 716-718).
 *
 * The RPC owns the transaction, the identifiers, the timestamps, replay and
 * conflict detection. This adapter carries one command in and one answer out;
 * it holds no authority, and the client it is given is the caller's own.
 */

const operationResultSchema = z.strictObject({
  version: z.literal(1),
  operation_id: receivingId,
  operation_key: receivingId,
  kind: z.enum(["receive", "reverse", "replace"]),
  receipt_id: receivingId.nullable(),
  reversed_receipt_id: receivingId.nullable(),
  event_ids: z.array(receivingId).min(1).max(2),
  committed_at: z.string().datetime({ offset: true }),
});

/** `result_value` as the RPC builds it (0153 lines 626-629). */
export function toOperationResult(value: unknown): OperationResult {
  const parsed = operationResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new ReceivingAdapterError("commit_result_unreadable", { cause: parsed.error });
  }
  return {
    version: 1,
    operationId: parsed.data.operation_id,
    operationKey: parsed.data.operation_key,
    kind: parsed.data.kind,
    receiptId: parsed.data.receipt_id,
    reversedReceiptId: parsed.data.reversed_receipt_id,
    eventIds: parsed.data.event_ids,
    committedAt: parsed.data.committed_at,
  };
}

const LEDGER_CODES = new Set<string>([
  "STOCK_COMMAND_INVALID",
  "STOCK_APPROVAL_UNAVAILABLE",
  "STOCK_CURRENCY_MISMATCH",
  "STOCK_RECEIPT_UNAVAILABLE",
  "STOCK_REVERSAL_UNAVAILABLE",
  "STOCK_PERMISSION_DENIED",
  "STOCK_OPERATION_CONFLICT",
  "STOCK_ALREADY_REVERSED",
  "STOCK_BALANCE_MISSING_OR_DRIFT",
  "STOCK_HISTORY_IMMUTABLE",
]);

/**
 * The least-specific code each SQLSTATE can carry, for messages we do not know.
 *
 * 23505 is deliberately absent. Every other SQLSTATE here is raised by 0153
 * only through `raise exception using errcode=…,message='STOCK_…'`, so an
 * unrecognized message still means one of that code's ledger rejections. 23505
 * is also Postgres's own unique_violation: a genuine index collision anywhere
 * inside the RPC surfaces with a `duplicate key value…` message and is a fault,
 * not a replay with different details. Reporting it as `conflict` would tell
 * the operator their request was already submitted — a claim about their data
 * that nothing checked. A 23505 the ledger did raise still carries
 * STOCK_OPERATION_CONFLICT or STOCK_ALREADY_REVERSED and is matched above.
 */
const BY_SQLSTATE: Record<string, ReceivingErrorCode> = {
  "22023": "STOCK_COMMAND_INVALID",
  "42501": "STOCK_PERMISSION_DENIED",
  "23514": "STOCK_BALANCE_MISSING_OR_DRIFT",
};

/**
 * Maps a PostgREST failure back to the domain's vocabulary.
 *
 * `raise exception using errcode=…,message='STOCK_…'` reaches supabase-js as
 * `{ code: <SQLSTATE>, message: 'STOCK_…' }`, so the message IS the domain code
 * whenever the ledger raised one. Codes the ledger raises that the domain does
 * not name — STOCK_AUTH_REQUIRED, STOCK_ISOLATION_UNSUPPORTED,
 * STOCK_LOCATION_UNAVAILABLE, STOCK_ACCOUNT_UNAVAILABLE — fall back to their
 * SQLSTATE's least-specific code rather than being invented into the
 * vocabulary. A failure with no recognizable SQLSTATE is a transport fault, not
 * a rejection, and must never be shown as a denial.
 */
export function mapCommitError(error: { code?: string | null; message?: string | null }): Error {
  const message = (error.message ?? "").trim();
  const sqlState = (error.code ?? "").trim();
  if (LEDGER_CODES.has(message)) {
    return new ReceivingError(message as ReceivingErrorCode, { cause: error });
  }
  const bySqlState = BY_SQLSTATE[sqlState];
  if (bySqlState !== undefined) return new ReceivingError(bySqlState, { cause: error });
  return new ReceivingAdapterError("commit_unavailable", { cause: error });
}

const postingRowSchema = z.object({
  lot_id: z.string(),
  account_id: z.string(),
  quantity_delta: z.number(),
});

const accountRowSchema = z.object({
  id: z.string(),
  kind: z.enum(["available_sealed", "quarantine", "external_receipt"]),
});

const balanceRowSchema = z.object({
  lot_id: z.string(),
  account_id: z.string(),
  quantity: z.number(),
});

const movementRowSchema = z.object({
  id: z.string(),
  receipt_id: z.string(),
  owner_tenant_id: z.string(),
  venue_id: z.string(),
});

function parseRows<T extends z.ZodTypeAny>(
  schema: T,
  result: { data: unknown; error: unknown },
  reason: string,
): z.infer<T>[] {
  if (result.error) throw new ReceivingAdapterError(`${reason}_unavailable`, { cause: result.error });
  const parsed = z.array(schema).safeParse(result.data ?? []);
  if (!parsed.success) {
    throw new ReceivingAdapterError(`${reason}_unreadable`, { cause: parsed.error });
  }
  return parsed.data;
}

/** Postings joined to their account kind; `external_receipt` has no location. */
async function readPostings(
  client: ReceivingDb,
  movementId: string,
): Promise<ReversalPosting[]> {
  const postings = parseRows(postingRowSchema, await client.from("stock_postings")
    .select("lot_id,account_id,quantity_delta").eq("movement_id", movementId), "stock_postings");
  if (postings.length === 0) return [];
  const accounts = parseRows(accountRowSchema, await client.from("stock_accounts")
    .select("id,kind").in("id", [...new Set(postings.map((row) => row.account_id))]),
  "stock_accounts");
  const kinds = new Map(accounts.map((account) => [account.id, account.kind]));
  return postings.map((posting) => {
    const accountKind = kinds.get(posting.account_id);
    // A posting whose account the caller cannot read is not a posting we may
    // guess the kind of; the correction pre-flight must not silently skip it.
    if (accountKind === undefined) {
      throw new ReceivingAdapterError("stock_accounts_incomplete");
    }
    return {
      lotId: posting.lot_id,
      accountId: posting.account_id,
      accountKind,
      quantityDelta: posting.quantity_delta,
    };
  });
}

export function createStockLedgerAdapter(client: ReceivingDb): StockLedgerPort {
  return {
    /**
     * The RPC locks the package and derives the stored volume itself
     * (0153 lines 597-603); this reads the same approved projection the
     * operator saw, so an unapproved package is refused before the call.
     */
    async resolveReceiveTarget(
      scope: PilotScope,
      packageId: string,
    ): Promise<ReceiveTarget | null> {
      const rows = await readApprovedCatalog(client, scope, packageId);
      if (rows.length !== 1) return null;
      return {
        approvalId: rows[0].approvalId,
        packageId: rows[0].packageId,
        packageVolumeMl: rows[0].volumeMl,
      };
    },

    /**
     * The receive movement a correction would compensate, from the readable
     * movement/posting/account/balance tables. Absence and invisibility are the
     * same answer — null — exactly as the RPC's single
     * STOCK_RECEIPT_UNAVAILABLE is.
     */
    async findReceiveEvent(
      scope: PilotScope,
      receiptId: string,
    ): Promise<ReceiveEventView | null> {
      const movements = parseRows(movementRowSchema, await client.from("stock_movements")
        .select("id,receipt_id,owner_tenant_id,venue_id")
        .eq("receipt_id", receiptId).eq("kind", "receive")
        .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId), "stock_movements");
      if (movements.length !== 1) return null;
      const movement = movements[0];

      const reversals = parseRows(z.object({ id: z.string() }),
        await client.from("stock_movements").select("id")
          .eq("reverses_movement_id", movement.id), "stock_reversals");
      const postings = await readPostings(client, movement.id);
      const balances = postings.length === 0 ? [] : parseRows(balanceRowSchema,
        await client.from("stock_balances").select("lot_id,account_id,quantity")
          .in("lot_id", [...new Set(postings.map((posting) => posting.lotId))]),
        "stock_balances");

      const accountIds = new Set(postings.map((posting) => posting.accountId));
      return {
        movementId: movement.id,
        receiptId: movement.receipt_id,
        businessId: movement.owner_tenant_id,
        venueId: movement.venue_id,
        reversed: reversals.length > 0,
        postings,
        balances: balances
          .filter((balance) => accountIds.has(balance.account_id))
          .map((balance) => ({
            lotId: balance.lot_id,
            accountId: balance.account_id,
            quantity: balance.quantity,
          })),
      };
    },

    /**
     * One `pilot_commit_receipt` call.
     *
     * A fresh commit and a replay return byte-identical jsonb (0153 line 571
     * returns the stored `old_op.result`), and `stock_operations` is revoked
     * from every API role, so this adapter CANNOT tell them apart and reports
     * `committed` — the port's documented answer for exactly this case.
     * STOCK_OPERATION_CONFLICT comes back as the `conflict` value, so the
     * caller has to handle it rather than catch it.
     */
    async commitReceipt(request: CommitRequest): Promise<CommitOutcome> {
      const { data, error } = await client.rpc("pilot_commit_receipt", {
        p_business_id: request.businessId,
        p_venue_id: request.venueId,
        p_operation_key: request.operationKey,
        p_command: request.command,
      });
      if (error) {
        const mapped = mapCommitError(error);
        if (mapped instanceof ReceivingError && mapped.code === "STOCK_OPERATION_CONFLICT") {
          return { status: "conflict" };
        }
        throw mapped;
      }
      const result = toOperationResult(data);
      const kind = z.object({ kind: z.enum(["receive", "reverse", "replace"]) }).parse(request.command).kind;
      const target = kind === "receive" ? null : z.object({ receipt_id: receivingId }).parse(request.command).receipt_id;
      const shapeMatches = kind === "receive" ? result.receiptId !== null && result.reversedReceiptId === null && result.eventIds.length === 1
        : kind === "reverse" ? result.receiptId === null && result.reversedReceiptId === target && result.eventIds.length === 1
          : result.receiptId !== null && result.receiptId !== target && result.reversedReceiptId === target && result.eventIds.length === 2;
      if (!shapeMatches || result.operationKey !== request.operationKey || result.kind !== kind || new Set(result.eventIds).size !== result.eventIds.length) {
        throw new ReceivingAdapterError("commit_result_mismatch");
      }
      return { status: "committed", result };
    },
  };
}

const cellarRowSchema = z.object({
  lot_id: z.string(),
  package_count: z.number(),
  package_volume_ml: z.number().int(),
  received_at: z.string(),
});

export type CommittedBalance = {
  lotId: string;
  packageCount: number;
  packageVolumeMl: number;
  receivedAt: string;
};

/**
 * Read-after-write of the committed balance, from `public.stock_cellar`
 * (0153 lines 757-765). Absence is reported as `null`, never as a commit
 * failure: the receipt is already durable by the time this runs.
 */
export async function readCommittedBalance(
  client: ReceivingDb,
  scope: PilotScope,
  receiptId: string,
): Promise<CommittedBalance | null> {
  const { data, error } = await client.from("stock_cellar")
    .select("lot_id,package_count,package_volume_ml,received_at")
    .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId)
    .eq("receipt_id", receiptId);
  if (error) {
    // Best effort by design (the receipt is already durable), but a read
    // failure must be distinguishable from an absent balance in the server log.
    console.error("[pilot/receiving] balance read-back failed", error.code);
    return null;
  }
  const parsed = z.array(cellarRowSchema).safeParse(data ?? []);
  if (!parsed.success || parsed.data.length !== 1) return null;
  const row = parsed.data[0];
  return {
    lotId: row.lot_id,
    packageCount: row.package_count,
    packageVolumeMl: row.package_volume_ml,
    receivedAt: row.received_at,
  };
}
