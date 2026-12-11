import { describe, expect, it, vi } from "vitest";

import { hashCanonicalPayload } from "./canonical-json";
import {
  assertReversible,
  canonicalCorrectionPayload,
  correct,
  parseCorrectionCommand,
} from "./correct";
import type { CorrectionPorts } from "./correct";
import { DEFAULT_RECEIVE_TARGET, createInMemoryLedger } from "./in-memory-ledger";
import type { ReceiveEventView } from "./ledger-port";
import { parseReceiveCommand } from "./receipt-command";
import { receive } from "./receive";
import type { AuthorityPort } from "./types";

const ACTOR = "44444444-4444-4444-8444-444444444444";
const BUSINESS = "11111111-1111-4111-8111-111111111111";
const VENUE = "22222222-2222-4222-8222-222222222222";
const OTHER_VENUE = "99999999-9999-4999-8999-999999999999";
const SCOPE = { businessId: BUSINESS, venueId: VENUE };
/** The double mints ids in order; the first receive's receipt is the second. */
const RECEIPT_ID = "00000000-0000-4000-8000-000000000002";
const ABSENT_RECEIPT_ID = "00000000-0000-4000-8000-000000000999";

const RECEIVE = {
  actorId: ACTOR,
  businessId: BUSINESS,
  venueId: VENUE,
  operationKey: "55555555-5555-4555-8555-555555555555",
  approvalId: DEFAULT_RECEIVE_TARGET.approvalId,
  packageId: DEFAULT_RECEIVE_TARGET.packageId,
  packageCount: 6,
  packageVolumeMl: 750,
  unitKind: "package",
  sourceRef: "INV-2026-0912",
} as const;

const CORRECTION = {
  actorId: ACTOR,
  businessId: BUSINESS,
  venueId: VENUE,
  operationKey: "77777777-7777-4777-8777-777777777777",
  receiptId: RECEIPT_ID,
  reason: "Delivery short by six bottles.",
  sourceRef: "INV-2026-0912",
} as const;

function authorityAllowing(allowed = true): AuthorityPort {
  return { decide: vi.fn(() => Promise.resolve({ allowed })) };
}

function portsFor(
  ledger: ReturnType<typeof createInMemoryLedger>,
  allowed = true,
): CorrectionPorts {
  return { ledger: ledger.port, authority: authorityAllowing(allowed) };
}

async function ledgerWithOneReceipt(
  venueId: string = VENUE,
): Promise<ReturnType<typeof createInMemoryLedger>> {
  const ledger = createInMemoryLedger();
  await receive(parseReceiveCommand({ ...RECEIVE, venueId }), {
    ledger: ledger.port,
    authority: authorityAllowing(),
  });
  return ledger;
}

function viewWith(balances: ReceiveEventView["balances"]): ReceiveEventView {
  return {
    movementId: "00000000-0000-4000-8000-000000000004",
    receiptId: RECEIPT_ID,
    businessId: BUSINESS,
    venueId: VENUE,
    reversed: false,
    postings: [
      { lotId: "lot-1", accountId: "account-available", accountKind: "available_sealed", quantityDelta: 6 },
      { lotId: "lot-1", accountId: "account-external", accountKind: "external_receipt", quantityDelta: -6 },
    ],
    balances,
  };
}

describe("parseCorrectionCommand", () => {
  it.each([
    ["an empty reason", { reason: "" }],
    ["an untrimmed reason", { reason: " short " }],
    ["a reason over 1000 characters", { reason: "x".repeat(1001) }],
    ["a malformed receipt id", { receiptId: 42 }],
    ["a receipt id that is not a uuid", { receiptId: "receipt-1" }],
    ["an unexpected key", { packageCount: 6 }],
  ])("rejects %s with the ledger's invalid-command code", (_label, patch) => {
    expect(() => parseCorrectionCommand({ ...CORRECTION, ...patch }))
      .toThrowError(expect.objectContaining({ code: "STOCK_COMMAND_INVALID" }));
  });

  it("hashes an upper-case receipt id exactly as its lower-case form", () => {
    const lower = parseCorrectionCommand(CORRECTION);
    const upper = parseCorrectionCommand({ ...CORRECTION, receiptId: RECEIPT_ID.toUpperCase() });

    expect(upper.receiptId).toBe(lower.receiptId);
    expect(hashCanonicalPayload(canonicalCorrectionPayload(upper, ACTOR)))
      .toBe(hashCanonicalPayload(canonicalCorrectionPayload(lower, ACTOR)));
  });
});

describe("assertReversible", () => {
  it("accepts a reversal the physical balance can absorb", () => {
    expect(() => assertReversible(viewWith([{ lotId: "lot-1", accountId: "account-available", quantity: 6 }])))
      .not.toThrow();
  });

  it("refuses when the physical balance row is absent", () => {
    expect(() => assertReversible(viewWith([])))
      .toThrowError(expect.objectContaining({
        code: "STOCK_REVERSAL_UNAVAILABLE",
        sqlState: "22023",
      }));
  });

  it("refuses when the physical balance cannot absorb the reversal", () => {
    expect(() => assertReversible(viewWith([{ lotId: "lot-1", accountId: "account-available", quantity: 2 }])))
      .toThrowError(expect.objectContaining({ code: "STOCK_REVERSAL_UNAVAILABLE" }));
  });

  it("does not require a balance row for the boundary account", () => {
    // 0153's precheck joins custody_locations, and external_receipt has none.
    expect(() => assertReversible(viewWith([{ lotId: "lot-1", accountId: "account-available", quantity: 6 }])))
      .not.toThrow();
  });
});

describe("correct", () => {
  it("appends a compensating entry without erasing the original", async () => {
    const ledger = await ledgerWithOneReceipt();
    const before = ledger.state();

    const outcome = await correct(parseCorrectionCommand(CORRECTION), portsFor(ledger));

    const after = ledger.state();
    expect(outcome.status).toBe("committed");
    expect(outcome.result.kind).toBe("reverse");
    expect(outcome.result.reversedReceiptId).toBe(RECEIPT_ID);
    expect(outcome.result.receiptId).toBeNull();
    expect(after.receipts).toEqual(before.receipts);
    expect(after.movements).toHaveLength(2);
    expect(after.movements[0]).toEqual(before.movements[0]);
    expect(after.postings).toHaveLength(4);
  });

  it("mirrors the original postings exactly, negated", async () => {
    const ledger = await ledgerWithOneReceipt();

    await correct(parseCorrectionCommand(CORRECTION), portsFor(ledger));

    const state = ledger.state();
    const reversal = state.movements.find((movement) => movement.kind === "reverse");
    expect(reversal?.reversesMovementId).toBe(state.movements[0].movementId);
    expect(reversal?.reasonCode).toBe(CORRECTION.reason);
    expect(
      state.postings
        .filter((posting) => posting.movementId === reversal?.movementId)
        .map((posting) => [posting.accountKind, posting.quantityDelta, posting.postingOrdinal]),
    ).toEqual([["available_sealed", -6, 1], ["external_receipt", 6, 2]]);
  });

  it("recalculates the balance to zero at the next posting version", async () => {
    const ledger = await ledgerWithOneReceipt();

    await correct(parseCorrectionCommand(CORRECTION), portsFor(ledger));

    const available = ledger.state().balances
      .find((balance) => balance.accountKind === "available_sealed");
    expect(available).toMatchObject({ quantity: 0, postingVersion: 2 });
  });

  it("denies an unauthorized actor before the command reaches the ledger", async () => {
    const ledger = await ledgerWithOneReceipt();
    const before = ledger.state();
    const ports = portsFor(ledger, false);
    const commit = vi.spyOn(ports.ledger, "commitReceipt");

    await expect(correct(parseCorrectionCommand(CORRECTION), ports)).rejects.toMatchObject({
      code: "STOCK_PERMISSION_DENIED",
      sqlState: "42501",
    });
    expect(commit).not.toHaveBeenCalled();
    expect(ledger.state()).toEqual(before);
  });

  it("asks for correction authority, not receive authority", async () => {
    const ledger = await ledgerWithOneReceipt();
    const ports = portsFor(ledger);

    await correct(parseCorrectionCommand(CORRECTION), ports);

    expect(ports.authority.decide).toHaveBeenCalledWith({
      actorId: ACTOR,
      businessId: BUSINESS,
      venueId: VENUE,
      required: ["can_correct"],
    });
  });

  it("answers a foreign-venue receipt exactly as it answers a missing one", async () => {
    const foreign = await ledgerWithOneReceipt(OTHER_VENUE);
    const present = await ledgerWithOneReceipt();

    const foreignFailure = await correct(parseCorrectionCommand(CORRECTION), portsFor(foreign))
      .catch((error: Error) => error);
    const missingFailure = await correct(
      parseCorrectionCommand({ ...CORRECTION, receiptId: ABSENT_RECEIPT_ID }),
      portsFor(present),
    ).catch((error: Error) => error);

    expect(foreignFailure).toMatchObject({ code: "STOCK_RECEIPT_UNAVAILABLE", sqlState: "22023" });
    expect({ ...foreignFailure }).toEqual({ ...missingFailure });
    expect((foreignFailure as Error).message).toBe((missingFailure as Error).message);
    expect((foreignFailure as Error).name).toBe((missingFailure as Error).name);
  });

  it("refuses to reverse a receipt that already carries a reversal", async () => {
    const ledger = await ledgerWithOneReceipt();
    await correct(parseCorrectionCommand(CORRECTION), portsFor(ledger));

    await expect(correct(
      parseCorrectionCommand({ ...CORRECTION, operationKey: "88888888-8888-4888-8888-888888888888" }),
      portsFor(ledger),
    )).rejects.toMatchObject({ code: "STOCK_ALREADY_REVERSED", sqlState: "23505" });
  });

  it("is idempotent even though the receipt is already reversed", async () => {
    // The RPC resolves replay before it looks the target up, so the retry that
    // follows a lost response still returns the original result.
    const ledger = await ledgerWithOneReceipt();
    const command = parseCorrectionCommand(CORRECTION);
    const first = await correct(command, portsFor(ledger));
    const afterFirst = ledger.state();

    const retry = await correct(command, portsFor(ledger));

    expect(retry).toEqual(first);
    expect(ledger.state()).toEqual(afterFirst);
    expect(ledger.state().movements).toHaveLength(2);
  });

  it("rejects the same correction key carrying a different reason", async () => {
    const ledger = await ledgerWithOneReceipt();
    await correct(parseCorrectionCommand(CORRECTION), portsFor(ledger));

    await expect(correct(
      parseCorrectionCommand({ ...CORRECTION, reason: "A different reason." }),
      portsFor(ledger),
    )).rejects.toMatchObject({ code: "STOCK_OPERATION_CONFLICT" });
  });

  it("finds the receive event a caller would pre-flight against", async () => {
    const ledger = await ledgerWithOneReceipt();

    const view = await ledger.port.findReceiveEvent(SCOPE, RECEIPT_ID);

    expect(view).toMatchObject({ receiptId: RECEIPT_ID, reversed: false });
    expect(() => assertReversible(view!)).not.toThrow();
  });
});
