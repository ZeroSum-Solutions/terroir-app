import { describe, expect, it, vi } from "vitest";

import { hashCanonicalPayload } from "./canonical-json";
import {
  DEFAULT_ACTOR_ID,
  DEFAULT_RECEIVE_TARGET,
  createInMemoryLedger,
} from "./in-memory-ledger";
import { canonicalCommand, canonicalPayload, parseReceiveCommand } from "./receipt-command";
import { capabilitiesFor, receive } from "./receive";
import type { ReceivePorts } from "./receive";
import type { AuthorityPort } from "./types";

const BASE = {
  // public.actors.id — the ledger's actor, the one the double derives too.
  actorId: DEFAULT_ACTOR_ID,
  businessId: "11111111-1111-4111-8111-111111111111",
  venueId: "22222222-2222-4222-8222-222222222222",
  operationKey: "55555555-5555-4555-8555-555555555555",
  approvalId: DEFAULT_RECEIVE_TARGET.approvalId,
  packageId: DEFAULT_RECEIVE_TARGET.packageId,
  packageCount: 6,
  packageVolumeMl: 750,
  unitKind: "package",
  sourceRef: "INV-2026-0912",
} as const;

const SECOND_KEY = "66666666-6666-4666-8666-666666666666";

function authorityAllowing(allowed = true): AuthorityPort {
  return { decide: vi.fn(() => Promise.resolve({ allowed })) };
}

function portsFor(
  ledger: ReturnType<typeof createInMemoryLedger>,
  authority: AuthorityPort = authorityAllowing(),
): ReceivePorts {
  return { ledger: ledger.port, authority };
}

describe("capabilitiesFor", () => {
  it("asks only for receive authority when no cost is entered", () => {
    expect(capabilitiesFor(parseReceiveCommand(BASE))).toEqual(["can_receive"]);
  });

  it("asks for cost entry and cost visibility when the command carries a cost", () => {
    const costed = parseReceiveCommand({ ...BASE, cost: { costMinor: "4250", currency: "USD" } });

    expect(capabilitiesFor(costed)).toEqual(["can_receive", "enter_cost", "view_cost"]);
  });
});

describe("receive", () => {
  it("commits a fresh receipt through one RPC call", async () => {
    const ledger = createInMemoryLedger();
    const ports = portsFor(ledger);
    const commitSpy = vi.spyOn(ports.ledger, "commitReceipt");

    const outcome = await receive(parseReceiveCommand(BASE), ports);

    expect(outcome.status).toBe("committed");
    expect(outcome.result.kind).toBe("receive");
    expect(outcome.result.receiptId).not.toBeNull();
    expect(commitSpy).toHaveBeenCalledTimes(1);
  });

  it("hands the RPC the canonical command and its payload hash, and no identifiers", async () => {
    const ledger = createInMemoryLedger();
    const ports = portsFor(ledger);
    const commitSpy = vi.spyOn(ports.ledger, "commitReceipt");
    const command = parseReceiveCommand(BASE);

    await receive(command, ports);

    expect(commitSpy.mock.calls[0][0]).toEqual({
      businessId: BASE.businessId,
      venueId: BASE.venueId,
      operationKey: BASE.operationKey,
      command: canonicalCommand(command),
      payloadSha256: hashCanonicalPayload(canonicalPayload(command)),
    });
  });

  it("stores the hash it computes itself, not the one the caller handed it", async () => {
    const ledger = createInMemoryLedger();
    const command = parseReceiveCommand(BASE);

    await receive(command, portsFor(ledger));

    expect(ledger.state().operations[0].payloadSha256)
      .toBe(hashCanonicalPayload(canonicalPayload(command)));
  });

  it("refuses a payload whose actor is not the actors.id the ledger derives", async () => {
    // The wrong-field bug in the flesh: a command carrying auth.users.id where
    // public.actors.id belongs hashes to something the ledger never computes.
    const authUserId = "99999999-9999-4999-8999-999999999999";
    const ledger = createInMemoryLedger({ actorId: DEFAULT_ACTOR_ID });
    const wrongActor = parseReceiveCommand({ ...BASE, actorId: authUserId });

    expect(hashCanonicalPayload(canonicalPayload(wrongActor)))
      .not.toBe(hashCanonicalPayload(canonicalPayload(parseReceiveCommand(BASE))));
    await expect(receive(wrongActor, portsFor(ledger)))
      .rejects.toThrow(/canonical payload disagrees/);
    expect(ledger.state().operations).toEqual([]);
  });

  it("records the receipt, the lot and the two-sided posting the ledger writes", async () => {
    const ledger = createInMemoryLedger();

    await receive(parseReceiveCommand(BASE), portsFor(ledger));

    const state = ledger.state();
    expect(state.receipts).toHaveLength(1);
    expect(state.receipts[0].sourceSystem).toBe("manual_pilot");
    expect(state.lots[0].packageVolumeMl).toBe(750);
    expect(state.postings.map((posting) => posting.quantityDelta)).toEqual([6, -6]);
    expect(state.postings.reduce((sum, posting) => sum + posting.quantityDelta, 0)).toBe(0);
    const available = state.balances.find((balance) => balance.accountKind === "available_sealed");
    expect(available).toMatchObject({ quantity: 6, postingVersion: 1 });
  });

  it("replays a committed receipt after approval disappears, but rejects new writes", async () => {
    let target: typeof DEFAULT_RECEIVE_TARGET | null = DEFAULT_RECEIVE_TARGET;
    const ledger = createInMemoryLedger({ get target() { return target; } });
    const ports = portsFor(ledger);
    const command = parseReceiveCommand(BASE);
    const first = await receive(command, ports);
    const afterFirst = ledger.state();
    target = null;

    await expect(receive(command, ports)).resolves.toEqual(first);
    await expect(receive(parseReceiveCommand({ ...BASE, packageCount: 7 }), ports))
      .rejects.toMatchObject({ code: "STOCK_OPERATION_CONFLICT" });
    await expect(receive(parseReceiveCommand({ ...BASE, operationKey: SECOND_KEY }), ports))
      .rejects.toMatchObject({ code: "STOCK_APPROVAL_UNAVAILABLE" });
    expect(ledger.state()).toEqual(afterFirst);

    const commit = vi.spyOn(ledger.port, "commitReceipt");
    await expect(receive(command, portsFor(ledger, authorityAllowing(false))))
      .rejects.toMatchObject({ code: "STOCK_PERMISSION_DENIED" });
    expect(commit).not.toHaveBeenCalled();
  });

  it("is idempotent: a retry returns the same result and writes nothing", async () => {
    const ledger = createInMemoryLedger();
    const command = parseReceiveCommand(BASE);
    const first = await receive(command, portsFor(ledger));
    const afterFirst = ledger.state();

    const retry = await receive(command, portsFor(ledger));

    expect(retry).toEqual(first);
    expect(ledger.state()).toEqual(afterFirst);
    expect(ledger.state().receipts).toHaveLength(1);
    expect(ledger.state().postings).toHaveLength(2);
  });

  it("rejects the same key carrying a different payload", async () => {
    const ledger = createInMemoryLedger();
    await receive(parseReceiveCommand(BASE), portsFor(ledger));

    await expect(receive(parseReceiveCommand({ ...BASE, packageCount: 7 }), portsFor(ledger)))
      .rejects.toMatchObject({ code: "STOCK_OPERATION_CONFLICT", sqlState: "23505" });
    expect(ledger.state().operations).toHaveLength(1);
  });

  it("lets two commands with different keys both commit and accumulate the balance", async () => {
    // The unique operation key and the RPC's row locks are the concurrency
    // control; there is no client-side version to lose.
    const ledger = createInMemoryLedger();
    const ports = portsFor(ledger);

    const [first, second] = await Promise.all([
      receive(parseReceiveCommand(BASE), ports),
      receive(parseReceiveCommand({ ...BASE, operationKey: SECOND_KEY }), ports),
    ]);

    expect(first.status).toBe("committed");
    expect(second.status).toBe("committed");
    expect(first.result.receiptId).not.toBe(second.result.receiptId);
    const state = ledger.state();
    expect(state.operations).toHaveLength(2);
    expect(
      state.balances
        .filter((balance) => balance.accountKind === "available_sealed")
        .reduce((sum, balance) => sum + balance.quantity, 0),
    ).toBe(12);
  });

  it("denies an actor without receive authority before touching the ledger", async () => {
    const ledger = createInMemoryLedger();
    const ports = portsFor(ledger, authorityAllowing(false));
    const resolveSpy = vi.spyOn(ports.ledger, "resolveReceiveTarget");
    const commitSpy = vi.spyOn(ports.ledger, "commitReceipt");

    await expect(receive(parseReceiveCommand(BASE), ports)).rejects.toMatchObject({
      code: "STOCK_PERMISSION_DENIED",
      sqlState: "42501",
    });
    expect(resolveSpy).not.toHaveBeenCalled();
    expect(commitSpy).not.toHaveBeenCalled();
  });

  it("requires cost authority on the same grant for a costed receive", async () => {
    const ledger = createInMemoryLedger();
    const authority = authorityAllowing();
    const ports = portsFor(ledger, authority);

    await receive(
      parseReceiveCommand({ ...BASE, cost: { costMinor: "4250", currency: "USD" } }),
      ports,
    );

    expect(authority.decide).toHaveBeenCalledWith({
      actorId: BASE.actorId,
      businessId: BASE.businessId,
      venueId: BASE.venueId,
      required: ["can_receive", "enter_cost", "view_cost"],
    });
    expect(ledger.state().money[0]).toMatchObject({
      componentKind: "product",
      amountMinor: "4250",
      sourceAmountText: "4250",
      currency: "USD",
      basis: "per_package",
      normalizationVersion: "minor_integer_v1",
    });
  });

  it("records no money component when the command carries no cost", async () => {
    const ledger = createInMemoryLedger();

    await receive(parseReceiveCommand(BASE), portsFor(ledger));

    expect(ledger.state().money).toEqual([]);
  });

  it("refuses a package the approved catalog does not carry", async () => {
    const ledger = createInMemoryLedger({ target: null });

    await expect(receive(parseReceiveCommand(BASE), portsFor(ledger))).rejects.toMatchObject({
      code: "STOCK_APPROVAL_UNAVAILABLE",
      sqlState: "22023",
    });
    expect(ledger.state().receipts).toHaveLength(0);
  });

  it("refuses a command whose approval does not cover the resolved package", async () => {
    const ledger = createInMemoryLedger();

    await expect(receive(
      parseReceiveCommand({ ...BASE, approvalId: "aaaaaaaa-0000-4000-8000-000000000099" }),
      portsFor(ledger),
    )).rejects.toMatchObject({ code: "STOCK_APPROVAL_UNAVAILABLE" });
  });

  it("refuses a command whose reviewed volume disagrees with the package", async () => {
    const ledger = createInMemoryLedger({
      target: { ...DEFAULT_RECEIVE_TARGET, packageVolumeMl: 1500 },
    });

    await expect(receive(parseReceiveCommand(BASE), portsFor(ledger))).rejects.toMatchObject({
      code: "STOCK_COMMAND_INVALID",
      sqlState: "22023",
    });
    expect(ledger.state().receipts).toHaveLength(0);
  });

  it("stores the volume the ledger read from the package", async () => {
    const ledger = createInMemoryLedger({
      target: { ...DEFAULT_RECEIVE_TARGET, packageVolumeMl: 1500 },
    });

    await receive(parseReceiveCommand({ ...BASE, packageVolumeMl: 1500 }), portsFor(ledger));

    expect(ledger.state().lots[0].packageVolumeMl).toBe(1500);
  });

  it.each(["operation", "receipt", "event", "balance"] as const)(
    "leaves the ledger untouched when the commit fails at the %s boundary",
    async (stage) => {
      const ledger = createInMemoryLedger();
      const before = ledger.state();
      ledger.failNext(stage);

      await expect(receive(parseReceiveCommand(BASE), portsFor(ledger))).rejects.toThrow();

      expect(ledger.state()).toEqual(before);
    },
  );
});
