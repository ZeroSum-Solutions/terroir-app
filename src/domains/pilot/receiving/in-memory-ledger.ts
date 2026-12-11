import { hashCanonicalPayload } from "./canonical-json";
import { ReceivingError } from "./errors";
import type {
  CommitOutcome,
  CommitRequest,
  OperationResult,
  ReceiveEventView,
  ReceiveTarget,
} from "./ledger-port";
import type { StockLedgerPort } from "./ledger-port";
import { readCommand } from "./in-memory-rows";
import type {
  BalanceRow,
  CommandFields,
  LedgerSnapshot,
  PostingRow,
  ReceiptRow,
} from "./in-memory-rows";
import type { PilotScope } from "./types";

/**
 * An in-memory emulation of `public.pilot_commit_receipt`, for the domain's own
 * tests. It is not a production adapter and is deliberately absent from
 * `index.ts`.
 *
 * It reproduces the parts of the RPC the domain depends on: replay returning
 * the stored result and conflict raised, both decided against a payload hash
 * this double COMPUTES ITSELF from the stored command and its own actor, the
 * way the RPC does (0153 lines 562-571), all
 * identifiers and the commit instant minted inside the call, the two-sided
 * receive posting, the exact mirrored reversal, unconditional
 * `posting_version` increments, the non-negative physical balance rule, and
 * append-only history. A commit is applied in one assignment, so a failure
 * injected at any write boundary leaves recorded state identical.
 *
 * `state()` exposes `operations`, which no API role may read in the real
 * database (0153 line 712). That is test introspection, not a capability the
 * port offers.
 *
 * `CommitRequest.payloadSha256` is never trusted or stored: the real RPC takes
 * no hash argument, it hashes what IT builds from the command and the actor IT
 * derives (0153 line 548). This double does the same, with `actorId` standing
 * in for the session's actor row, then throws if the caller's copy disagrees —
 * double-only strictness, so a payload built from the wrong field (auth.users.id
 * where public.actors.id belongs) is caught by a test, not only by a database.
 */

export type { LedgerSnapshot } from "./in-memory-rows";

/** The write boundaries a test can fail the emulated RPC at. */
export type CommitStage = "operation" | "receipt" | "event" | "balance";

export const DEFAULT_RECEIVE_TARGET: ReceiveTarget = {
  approvalId: "aaaaaaaa-0000-4000-8000-000000000001",
  packageId: "bbbbbbbb-0000-4000-8000-000000000001",
  packageVolumeMl: 750,
};

export const DEFAULT_COMMITTED_AT = "2026-09-09T18:00:00.000000Z";

/** The `public.actors.id` this double answers `current_actor_id()` with. */
export const DEFAULT_ACTOR_ID = "44444444-4444-4444-8444-444444444444";

export type InMemoryLedger = {
  port: StockLedgerPort;
  state(): LedgerSnapshot;
  failNext(stage: CommitStage | null): void;
};

const AVAILABLE_ACCOUNT = "account-available";
const BOUNDARY_ACCOUNT = "account-external";

function balanceKey(lotId: string, accountId: string): string {
  return `${lotId}|${accountId}`;
}

export function createInMemoryLedger(
  options: { target?: ReceiveTarget | null; committedAt?: string; actorId?: string } = {},
): InMemoryLedger {
  const currentTarget = () => options.target === undefined ? DEFAULT_RECEIVE_TARGET : options.target;
  const committedAt = options.committedAt ?? DEFAULT_COMMITTED_AT;
  const actorId = options.actorId ?? DEFAULT_ACTOR_ID;
  let snapshot: LedgerSnapshot = {
    operations: [],
    receipts: [],
    money: [],
    lots: [],
    movements: [],
    postings: [],
    balances: [],
  };
  let failStage: CommitStage | null = null;
  let minted = 0;

  function mint(): string {
    minted += 1;
    return `00000000-0000-4000-8000-${String(minted).padStart(12, "0")}`;
  }

  function stage(current: CommitStage): void {
    if (failStage === current) {
      failStage = null;
      throw new Error(`injected ledger failure at the ${current} boundary`);
    }
  }

  function applyPostings(
    rows: BalanceRow[],
    postings: PostingRow[],
  ): BalanceRow[] {
    const next = new Map(rows.map((row) => [balanceKey(row.lotId, row.accountId), { ...row }]));
    for (const posting of postings) {
      const key = balanceKey(posting.lotId, posting.accountId);
      const existing = next.get(key);
      const quantity = (existing?.quantity ?? 0) + posting.quantityDelta;
      // 0153's STOCK_BALANCE_DRIFT check: only the boundary account may go negative.
      if (posting.accountKind !== "external_receipt" && quantity < 0) {
        throw new ReceivingError("STOCK_REVERSAL_UNAVAILABLE");
      }
      next.set(key, {
        lotId: posting.lotId,
        accountId: posting.accountId,
        accountKind: posting.accountKind,
        quantity,
        // The RPC increments unconditionally under its row locks.
        postingVersion: (existing?.postingVersion ?? 0) + 1,
      });
    }
    return [...next.values()];
  }

  function commitReceiveCommand(
    request: CommitRequest,
    payloadSha256: string,
    fields: CommandFields,
  ): CommitOutcome {
    const target = currentTarget();
    if (target === null || target.approvalId !== fields.approvalId || target.packageId !== fields.packageId) {
      throw new ReceivingError("STOCK_APPROVAL_UNAVAILABLE");
    }
    const operationId = mint();
    const receiptId = mint();
    const lotId = mint();
    const movementId = mint();

    stage("receipt");
    const receipt: ReceiptRow = {
      receiptId,
      businessId: request.businessId,
      venueId: request.venueId,
      sourceSystem: "manual_pilot",
      sourceRef: fields.sourceRef,
      receivedByActorId: "",
      receivedAt: committedAt,
      lotId,
      approvalId: fields.approvalId,
      packageId: fields.packageId,
      packageCount: fields.packageCount,
      packageVolumeMl: target?.packageVolumeMl ?? 0,
    };

    stage("event");
    const postings: PostingRow[] = [
      {
        movementId,
        lotId,
        accountId: AVAILABLE_ACCOUNT,
        accountKind: "available_sealed",
        quantityDelta: fields.packageCount,
        postingOrdinal: 1,
      },
      {
        movementId,
        lotId,
        accountId: BOUNDARY_ACCOUNT,
        accountKind: "external_receipt",
        quantityDelta: -fields.packageCount,
        postingOrdinal: 2,
      },
    ];

    stage("balance");
    const balances = applyPostings(snapshot.balances, postings);
    const result: OperationResult = {
      version: 1,
      operationId,
      operationKey: request.operationKey,
      kind: "receive",
      receiptId,
      reversedReceiptId: null,
      eventIds: [movementId],
      committedAt,
    };

    snapshot = {
      operations: [...snapshot.operations, {
        operationId,
        operationKey: request.operationKey,
        businessId: request.businessId,
        venueId: request.venueId,
        kind: "receive",
        payloadSha256,
        result,
      }],
      receipts: [...snapshot.receipts, receipt],
      money: fields.cost === null ? snapshot.money : [...snapshot.money, {
        receiptId,
        componentKind: "product",
        amountMinor: fields.cost.costMinor,
        sourceAmountText: fields.cost.costMinor,
        currency: fields.cost.currency,
        basis: "per_package",
        normalizationStatus: "normalized",
        normalizationVersion: "minor_integer_v1",
        recordedAt: committedAt,
      }],
      lots: [...snapshot.lots, {
        lotId,
        packageId: fields.packageId,
        packageVolumeMl: target?.packageVolumeMl ?? 0,
        conditionState: "sound",
      }],
      movements: [...snapshot.movements, {
        movementId,
        receiptId,
        kind: "receive",
        occurredAt: committedAt,
        sourceRef: fields.sourceRef,
        reversesMovementId: null,
        reasonCode: null,
      }],
      postings: [...snapshot.postings, ...postings],
      balances,
    };
    return { status: "committed", result };
  }

  function commitReverseCommand(
    request: CommitRequest,
    payloadSha256: string,
    fields: CommandFields,
  ): CommitOutcome {
    const original = snapshot.movements.find((movement) =>
      movement.kind === "receive" && movement.receiptId === fields.receiptId);
    const receipt = snapshot.receipts.find((row) => row.receiptId === fields.receiptId);
    if (original === undefined || receipt === undefined
      || receipt.businessId !== request.businessId || receipt.venueId !== request.venueId) {
      throw new ReceivingError("STOCK_RECEIPT_UNAVAILABLE");
    }
    if (snapshot.movements.some((movement) => movement.reversesMovementId === original.movementId)) {
      throw new ReceivingError("STOCK_ALREADY_REVERSED");
    }

    const operationId = mint();
    const movementId = mint();

    stage("event");
    const postings: PostingRow[] = snapshot.postings
      .filter((posting) => posting.movementId === original.movementId)
      .map((posting) => ({ ...posting, movementId, quantityDelta: -posting.quantityDelta }));

    stage("balance");
    const balances = applyPostings(snapshot.balances, postings);
    const result: OperationResult = {
      version: 1,
      operationId,
      operationKey: request.operationKey,
      kind: "reverse",
      receiptId: null,
      reversedReceiptId: fields.receiptId,
      eventIds: [movementId],
      committedAt,
    };

    snapshot = {
      ...snapshot,
      operations: [...snapshot.operations, {
        operationId,
        operationKey: request.operationKey,
        businessId: request.businessId,
        venueId: request.venueId,
        kind: "reverse",
        payloadSha256,
        result,
      }],
      movements: [...snapshot.movements, {
        movementId,
        receiptId: fields.receiptId,
        kind: "reverse",
        occurredAt: committedAt,
        sourceRef: fields.sourceRef,
        reversesMovementId: original.movementId,
        reasonCode: fields.reason,
      }],
      postings: [...snapshot.postings, ...postings],
      balances,
    };
    return { status: "committed", result };
  }

  /**
   * `sha256(jsonb_build_array(1, business, venue, actor, normalized)::text)` —
   * 0153 lines 562-563, the shape `canonicalPayload` builds domain-side. The
   * actor is the LEDGER's, never anything the caller supplied.
   */
  function payloadHashOf(request: CommitRequest): string {
    return hashCanonicalPayload([
      1,
      request.businessId.toLowerCase(),
      request.venueId.toLowerCase(),
      actorId.toLowerCase(),
      request.command,
    ]);
  }

  function commit(request: CommitRequest): CommitOutcome {
    stage("operation");
    const payloadSha256 = payloadHashOf(request);
    if (payloadSha256 !== request.payloadSha256) {
      // Not an RPC behavior: the database never sees the caller's hash. This is
      // the double refusing to let a payload built from the wrong fields pass
      // as agreement, so a test sees the disagreement the database would.
      throw new Error(
        "the caller's canonical payload disagrees with the ledger's; "
          + "check the business, venue and actors.id bound into it",
      );
    }
    const existing = snapshot.operations.find((operation) =>
      operation.businessId === request.businessId
      && operation.venueId === request.venueId
      && operation.operationKey === request.operationKey);
    if (existing !== undefined) {
      // The RPC returns the stored result unchanged and says nothing about
      // having done so (0153 lines 565-571); the double must not say more.
      return existing.payloadSha256 === payloadSha256
        ? { status: "committed", result: structuredClone(existing.result) }
        : { status: "conflict" };
    }

    const fields = readCommand(request.command);
    return fields.kind === "receive"
      ? commitReceiveCommand(request, payloadSha256, fields)
      : commitReverseCommand(request, payloadSha256, fields);
  }

  function receiveEventFor(scope: PilotScope, receiptId: string): ReceiveEventView | null {
    const movement = snapshot.movements.find((row) =>
      row.kind === "receive" && row.receiptId === receiptId);
    const receipt = snapshot.receipts.find((row) => row.receiptId === receiptId);
    if (movement === undefined || receipt === undefined) return null;
    if (receipt.businessId !== scope.businessId || receipt.venueId !== scope.venueId) return null;
    const postings = snapshot.postings.filter((row) => row.movementId === movement.movementId);
    const keys = new Set(postings.map((posting) => balanceKey(posting.lotId, posting.accountId)));
    return {
      movementId: movement.movementId,
      receiptId,
      businessId: receipt.businessId,
      venueId: receipt.venueId,
      reversed: snapshot.movements.some((row) => row.reversesMovementId === movement.movementId),
      postings: postings.map((posting) => ({
        lotId: posting.lotId,
        accountId: posting.accountId,
        accountKind: posting.accountKind,
        quantityDelta: posting.quantityDelta,
      })),
      balances: snapshot.balances
        .filter((balance) => keys.has(balanceKey(balance.lotId, balance.accountId)))
        .map((balance) => ({
          lotId: balance.lotId,
          accountId: balance.accountId,
          quantity: balance.quantity,
        })),
    };
  }

  const port: StockLedgerPort = {
    resolveReceiveTarget(_scope: PilotScope, packageId: string) {
      const target = currentTarget();
      const found = target !== null && target.packageId === packageId ? { ...target } : null;
      return Promise.resolve(found);
    },
    findReceiveEvent(scope: PilotScope, receiptId: string) {
      const view = receiveEventFor(scope, receiptId);
      return Promise.resolve(view === null ? null : structuredClone(view));
    },
    commitReceipt(request: CommitRequest) {
      return Promise.resolve(commit(request));
    },
  };

  return {
    port,
    state: () => structuredClone(snapshot),
    failNext(nextStage) {
      failStage = nextStage;
    },
  };
}
