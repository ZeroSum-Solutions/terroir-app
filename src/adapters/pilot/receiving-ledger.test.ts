import { describe, expect, it } from "vitest";

import {
  createStockLedgerAdapter,
  mapCommitError,
  readCommittedBalance,
  toOperationResult,
} from "./receiving-ledger";
import { ReceivingAdapterError, createAuthorityAdapter } from "./receiving-catalog";
import {
  APPROVAL,
  BUSINESS,
  LOT,
  MOVEMENT,
  OPERATION_KEY,
  PACKAGE,
  RECEIPT,
  SCOPE,
  VENUE,
  fakeSupabase,
  rpcResult,
} from "./test-doubles";
import { isReceivingError, parseReceiveCommand, receive } from "@/domains/pilot/receiving";

const ACCOUNT_AVAILABLE = "f1000000-0000-0000-0000-000000000001";
const ACCOUNT_BOUNDARY = "f1000000-0000-0000-0000-000000000002";

const COMMAND = parseReceiveCommand({
  actorId: "50000000-0000-0000-0000-000000000001",
  businessId: BUSINESS,
  venueId: VENUE,
  operationKey: OPERATION_KEY,
  approvalId: APPROVAL,
  packageId: PACKAGE,
  packageCount: 6,
  packageVolumeMl: 750,
  unitKind: "package",
  sourceRef: "INV-42",
  cost: { costMinor: "1250", currency: "USD" },
});

const ALLOW = { decide: async () => ({ allowed: true }) };

describe("resolveReceiveTarget", () => {
  it("reports the approved package's stored volume and approval", async () => {
    const { client, calls } = fakeSupabase();
    const target = await createStockLedgerAdapter(client).resolveReceiveTarget(SCOPE, PACKAGE);
    expect(target).toEqual({ approvalId: APPROVAL, packageId: PACKAGE, packageVolumeMl: 750 });
    expect(calls.from).toEqual(["pilot_v1_approved_catalog", "pilot_v1_approved_catalog"]); // the second read is the empty page that ends the keyset scan
    expect(calls.eq).toContainEqual(["package_id", PACKAGE]);
  });

  it("answers null for a package with no approval visible in scope", async () => {
    const { client } = fakeSupabase({
      relations: { pilot_v1_approved_catalog: { data: [], error: null } },
    });
    await expect(createStockLedgerAdapter(client).resolveReceiveTarget(SCOPE, PACKAGE))
      .resolves.toBeNull();
  });
});

function eventRelations(overrides: Record<string, unknown> = {}) {
  return {
    sequences: {
      stock_movements: [
        { data: [{
          id: MOVEMENT, receipt_id: RECEIPT, owner_tenant_id: BUSINESS, venue_id: VENUE,
        }], error: null },
        overrides.reversals as { data: unknown; error: unknown } ?? { data: [], error: null },
      ],
    },
    relations: {
      stock_postings: overrides.postings as { data: unknown; error: unknown } ?? { data: [
        { lot_id: LOT, account_id: ACCOUNT_AVAILABLE, quantity_delta: 6 },
        { lot_id: LOT, account_id: ACCOUNT_BOUNDARY, quantity_delta: -6 },
      ], error: null },
      stock_accounts: overrides.accounts as { data: unknown; error: unknown } ?? { data: [
        { id: ACCOUNT_AVAILABLE, kind: "available_sealed" },
        { id: ACCOUNT_BOUNDARY, kind: "external_receipt" },
      ], error: null },
      stock_balances: overrides.balances as { data: unknown; error: unknown } ?? { data: [
        { lot_id: LOT, account_id: ACCOUNT_AVAILABLE, quantity: 6 },
        { lot_id: LOT, account_id: ACCOUNT_BOUNDARY, quantity: -6 },
      ], error: null },
    },
  };
}

describe("findReceiveEvent", () => {
  it("assembles the movement, its postings with account kinds, and the balances", async () => {
    const { client, calls } = fakeSupabase(eventRelations());
    const view = await createStockLedgerAdapter(client).findReceiveEvent(SCOPE, RECEIPT);
    expect(view).toEqual({
      movementId: MOVEMENT,
      receiptId: RECEIPT,
      businessId: BUSINESS,
      venueId: VENUE,
      reversed: false,
      postings: [
        { lotId: LOT, accountId: ACCOUNT_AVAILABLE, accountKind: "available_sealed", quantityDelta: 6 },
        { lotId: LOT, accountId: ACCOUNT_BOUNDARY, accountKind: "external_receipt", quantityDelta: -6 },
      ],
      balances: [
        { lotId: LOT, accountId: ACCOUNT_AVAILABLE, quantity: 6 },
        { lotId: LOT, accountId: ACCOUNT_BOUNDARY, quantity: -6 },
      ],
    });
    expect(calls.eq).toContainEqual(["kind", "receive"]);
    expect(calls.eq).toContainEqual(["owner_tenant_id", BUSINESS]);
    expect(calls.eq).toContainEqual(["venue_id", VENUE]);
  });

  it("reports an existing reversal", async () => {
    const { client } = fakeSupabase(eventRelations({
      reversals: { data: [{ id: "c2000000-0000-0000-0000-000000000001" }], error: null },
    }));
    const view = await createStockLedgerAdapter(client).findReceiveEvent(SCOPE, RECEIPT);
    expect(view?.reversed).toBe(true);
  });

  it("answers null when the receipt is not visible in this scope", async () => {
    const { client } = fakeSupabase({ relations: { stock_movements: { data: [], error: null } } });
    await expect(createStockLedgerAdapter(client).findReceiveEvent(SCOPE, RECEIPT))
      .resolves.toBeNull();
  });

  it("refuses to guess a posting whose account it cannot read", async () => {
    const { client } = fakeSupabase(eventRelations({
      accounts: { data: [{ id: ACCOUNT_AVAILABLE, kind: "available_sealed" }], error: null },
    }));
    await expect(createStockLedgerAdapter(client).findReceiveEvent(SCOPE, RECEIPT))
      .rejects.toBeInstanceOf(ReceivingAdapterError);
  });

  it("drops a balance row for an account this movement never posted to", async () => {
    const { client } = fakeSupabase(eventRelations({
      balances: { data: [
        { lot_id: LOT, account_id: ACCOUNT_AVAILABLE, quantity: 6 },
        { lot_id: LOT, account_id: "f1000000-0000-0000-0000-0000000000ff", quantity: 99 },
      ], error: null },
    }));
    const view = await createStockLedgerAdapter(client).findReceiveEvent(SCOPE, RECEIPT);
    expect(view?.balances).toEqual([{ lotId: LOT, accountId: ACCOUNT_AVAILABLE, quantity: 6 }]);
  });
});

describe("commitReceipt", () => {
  it("calls the RPC with the four arguments and the domain's canonical command", async () => {
    const { client, calls } = fakeSupabase({ rpc: { data: rpcResult(), error: null } });
    const outcome = await receive(COMMAND, {
      ledger: createStockLedgerAdapter(client),
      authority: ALLOW,
    });

    expect(calls.rpc).toHaveLength(1);
    expect(calls.rpc[0].name).toBe("pilot_commit_receipt");
    expect(calls.rpc[0].args).toEqual({
      p_business_id: BUSINESS,
      p_venue_id: VENUE,
      p_operation_key: OPERATION_KEY,
      p_command: {
        version: 1,
        kind: "receive",
        source_ref: "INV-42",
        approval_id: APPROVAL,
        package_id: PACKAGE,
        package_count: "6",
        cost: { cost_minor: "1250", currency: "USD" },
      },
    });
    expect(outcome.status).toBe("committed");
    expect(outcome.result).toEqual({
      version: 1,
      operationId: "a1000000-0000-0000-0000-000000000001",
      operationKey: OPERATION_KEY,
      kind: "receive",
      receiptId: RECEIPT,
      reversedReceiptId: null,
      eventIds: [MOVEMENT],
      committedAt: "2026-09-09T00:00:00.000000Z",
    });
  });

  it("returns the conflict as a value the caller must handle", async () => {
    const { client } = fakeSupabase({
      rpc: { data: null, error: { code: "23505", message: "STOCK_OPERATION_CONFLICT" } },
    });
    await expect(createStockLedgerAdapter(client).commitReceipt({
      businessId: BUSINESS,
      venueId: VENUE,
      operationKey: OPERATION_KEY,
      command: { version: 1 },
      payloadSha256: "0".repeat(64),
    })).resolves.toEqual({ status: "conflict" });
  });

  it("raises the conflict through the domain, which will not absorb it", async () => {
    const { client } = fakeSupabase({
      rpc: { data: null, error: { code: "23505", message: "STOCK_OPERATION_CONFLICT" } },
    });
    await expect(receive(COMMAND, {
      ledger: createStockLedgerAdapter(client), authority: ALLOW,
    })).rejects.toMatchObject({ code: "STOCK_OPERATION_CONFLICT" });
  });

  it("refuses a result that is not the ledger's documented shape", () => {
    expect(() => toOperationResult({ version: 2 })).toThrowError(ReceivingAdapterError);
  });

  it("denies before calling the RPC when the pre-flight refuses", async () => {
    const { client, calls } = fakeSupabase();
    await expect(receive(COMMAND, {
      ledger: createStockLedgerAdapter(client),
      authority: createAuthorityAdapter(client),
    })).rejects.toMatchObject({ code: "STOCK_PERMISSION_DENIED" });
    expect(calls.rpc).toEqual([]);
  });
});

describe("rpc error mapping", () => {
  const cases: [{ code: string; message: string }, string][] = [
    [{ code: "23505", message: "STOCK_OPERATION_CONFLICT" }, "STOCK_OPERATION_CONFLICT"],
    [{ code: "42501", message: "STOCK_PERMISSION_DENIED" }, "STOCK_PERMISSION_DENIED"],
    [{ code: "22023", message: "STOCK_COMMAND_INVALID" }, "STOCK_COMMAND_INVALID"],
    [{ code: "22023", message: "STOCK_APPROVAL_UNAVAILABLE" }, "STOCK_APPROVAL_UNAVAILABLE"],
    [{ code: "22023", message: "STOCK_CURRENCY_MISMATCH" }, "STOCK_CURRENCY_MISMATCH"],
    [{ code: "22023", message: "STOCK_RECEIPT_UNAVAILABLE" }, "STOCK_RECEIPT_UNAVAILABLE"],
    [{ code: "22023", message: "STOCK_REVERSAL_UNAVAILABLE" }, "STOCK_REVERSAL_UNAVAILABLE"],
    [{ code: "23505", message: "STOCK_ALREADY_REVERSED" }, "STOCK_ALREADY_REVERSED"],
    [{ code: "23514", message: "STOCK_BALANCE_MISSING_OR_DRIFT" }, "STOCK_BALANCE_MISSING_OR_DRIFT"],
    // Ledger codes outside the domain vocabulary keep their SQLSTATE's meaning.
    [{ code: "42501", message: "STOCK_AUTH_REQUIRED" }, "STOCK_PERMISSION_DENIED"],
    [{ code: "22023", message: "STOCK_ISOLATION_UNSUPPORTED" }, "STOCK_COMMAND_INVALID"],
    [{ code: "22023", message: "STOCK_LOCATION_UNAVAILABLE" }, "STOCK_COMMAND_INVALID"],
    [{ code: "22023", message: "STOCK_ACCOUNT_UNAVAILABLE" }, "STOCK_COMMAND_INVALID"],
  ];

  it.each(cases)("maps %o to the domain code", (error, expected) => {
    const mapped = mapCommitError(error);
    expect(isReceivingError(mapped)).toBe(true);
    expect(mapped.message).toBe(expected);
  });

  it("treats a raw unique violation as a fault, never as an idempotency conflict", () => {
    // Postgres's own unique_violation, not one the ledger raised: reporting it
    // as a conflict would claim the operator's request was already submitted.
    const mapped = mapCommitError({
      code: "23505",
      message: 'duplicate key value violates unique constraint "stock_lots_pkey"',
    });
    expect(mapped).toBeInstanceOf(ReceivingAdapterError);
    expect(isReceivingError(mapped)).toBe(false);
  });

  it("treats an unrecognizable failure as unavailability, not a denial", () => {
    const mapped = mapCommitError({ code: "PGRST301", message: "JWT expired" });
    expect(mapped).toBeInstanceOf(ReceivingAdapterError);
    expect(isReceivingError(mapped)).toBe(false);
  });

  it("propagates a transport fault as an adapter error, not a conflict", async () => {
    const { client } = fakeSupabase({
      rpc: { data: null, error: { code: "PGRST301", message: "JWT expired" } },
    });
    await expect(createStockLedgerAdapter(client).commitReceipt({
      businessId: BUSINESS,
      venueId: VENUE,
      operationKey: OPERATION_KEY,
      command: { version: 1 },
      payloadSha256: "0".repeat(64),
    })).rejects.toBeInstanceOf(ReceivingAdapterError);
  });
});

describe("committed balance read-back", () => {
  it("returns the single in-scope cellar row for the receipt", async () => {
    const { client, calls } = fakeSupabase({
      relations: { stock_cellar: { data: [{
        lot_id: LOT,
        package_count: 6,
        package_volume_ml: 750,
        received_at: "2026-09-09T00:00:00.000Z",
      }], error: null } },
    });
    await expect(readCommittedBalance(client, SCOPE, RECEIPT)).resolves.toEqual({
      lotId: LOT,
      packageCount: 6,
      packageVolumeMl: 750,
      receivedAt: "2026-09-09T00:00:00.000Z",
    });
    expect(calls.from).toEqual(["stock_cellar"]);
  });

  it("reports absence as null rather than failing an already-durable commit", async () => {
    const { client } = fakeSupabase({
      relations: { stock_cellar: { data: null, error: { code: "42501" } } },
    });
    await expect(readCommittedBalance(client, SCOPE, RECEIPT)).resolves.toBeNull();
  });
});
