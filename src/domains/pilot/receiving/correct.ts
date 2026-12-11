import { z } from "zod";

import type { CanonicalJson } from "./canonical-json";
import { hashCanonicalPayload } from "./canonical-json";
import { ReceivingError } from "./errors";
import type { CorrectionLedgerPort, ReceiveEventView } from "./ledger-port";
import { interpretCommitOutcome } from "./receive";
import { isLedgerText } from "./text-rules";
import type { ReceiveOutcome } from "./receive";
import type { AuthorityPort } from "./types";

/**
 * Acceptance case 5: an authorized correction is a compensating entry.
 *
 * The ledger models a correction as a `reverse` command through the same
 * `pilot_commit_receipt` RPC, which appends a mirrored movement and leaves the
 * original receipt, line and postings untouched. The domain decides authority,
 * builds the canonical reverse command, and calls the RPC once.
 *
 * Authorization arrives as a decision from a port. The domain enforces it and
 * never looks it up, and it enforces it FIRST: a denied actor gets
 * STOCK_PERMISSION_DENIED before the command reaches the ledger at all.
 *
 * Everything after that is the RPC's, in the RPC's order. It resolves replay
 * BEFORE it looks the target up (0153 lines 565-571, then 594-603), so a
 * replayed correction returns its original result even though the receipt is by
 * then already reversed and its balance already drawn down. A domain-side
 * precheck run ahead of the call would invert that order and turn every replay
 * into STOCK_ALREADY_REVERSED or STOCK_REVERSAL_UNAVAILABLE, breaking the
 * idempotency the pilot requires — so `assertReversible` below is exported for
 * pre-flight display only and is deliberately NOT called here.
 *
 * Because the lookup is the ledger's, an unreachable receipt answers uniformly:
 * the RPC finds the receive movement by `owner_tenant_id` and `venue_id`
 * together and raises one STOCK_RECEIPT_UNAVAILABLE when that returns nothing,
 * so a receipt in another venue is indistinguishable from one that never
 * existed.
 */

const UUID = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);

/** The ledger's btrim / [[:cntrl:]] / char_length rules; see text-rules.ts. */
function boundedText(max: number): z.ZodType<string> {
  return z.string().refine((value) => isLedgerText(value, max));
}

export const correctionCommandSchema = z.strictObject({
  actorId: UUID,
  businessId: UUID,
  venueId: UUID,
  operationKey: UUID,
  /**
   * The receipt whose receive movement is being compensated. The ledger casts
   * `receipt_id` to uuid before normalising it, so a malformed id is an invalid
   * command and case never changes the payload hash.
   */
  receiptId: UUID.transform((value) => value.toLowerCase()),
  /** `stock_movements.reason_code`: trimmed, 1..1000, no control characters. */
  reason: boundedText(1000),
  sourceRef: boundedText(400),
});

export type CorrectionCommand = z.infer<typeof correctionCommandSchema>;

export function parseCorrectionCommand(input: unknown): CorrectionCommand {
  const parsed = correctionCommandSchema.safeParse(input);
  if (!parsed.success) {
    throw new ReceivingError("STOCK_COMMAND_INVALID", { cause: parsed.error });
  }
  return parsed.data;
}

export type CorrectionPorts = {
  ledger: CorrectionLedgerPort;
  authority: AuthorityPort;
};

export type CorrectionOutcome = ReceiveOutcome;

/** `jsonb_build_array(1, business, venue, actor, {reverse command})`. */
export function canonicalCorrectionPayload(
  command: CorrectionCommand,
  actorId: string,
): CanonicalJson {
  return [
    1,
    command.businessId.toLowerCase(),
    command.venueId.toLowerCase(),
    actorId.toLowerCase(),
    canonicalCorrectionCommand(command),
  ];
}

/** The RPC's normalized `reverse` command. */
export function canonicalCorrectionCommand(command: CorrectionCommand): CanonicalJson {
  return {
    version: 1,
    kind: "reverse",
    source_ref: command.sourceRef,
    receipt_id: command.receiptId,
    reason: command.reason,
  };
}

/**
 * The RPC's own precheck, 0153 lines 617-623, as a pure pre-flight.
 *
 * It joins `custody_locations`, so only postings on accounts that HAVE one are
 * tested — the `external_receipt` boundary account has a null custody location
 * and is excluded. For every other posting the balance row must exist and must
 * still absorb the reversal, or the ledger raises STOCK_REVERSAL_UNAVAILABLE.
 *
 * IT IS A PARTIAL MIRROR, and deliberately so. The RPC's predicate also refuses
 * a posting whose custody location belongs to another venue or tenant, or whose
 * location or account is inactive (`c.venue_id<>p_venue_id or
 * c.tenant_id<>p_business_id or not c.active or not a.active`). `ReceiveEventView`
 * carries none of those columns — no custody location, no tenant, no active
 * flags — so this function CANNOT test them, and a receipt it passes may still
 * be refused by the ledger for any of the four. Closing the gap means widening
 * the port, not adding predicates here. The quantity rule is the only one it
 * shares, so treat a pass as "the balance can absorb it", never as "the ledger
 * will accept it".
 *
 * Callers may run this against `findReceiveEvent` to warn an operator before
 * they confirm. It must not gate `correct`: it would run ahead of the ledger's
 * replay resolution and reject legitimate retries.
 */
export function assertReversible(original: ReceiveEventView): void {
  const quantities = new Map(
    original.balances.map((balance) => [`${balance.lotId}|${balance.accountId}`, balance.quantity]),
  );
  for (const posting of original.postings) {
    if (posting.accountKind === "external_receipt") continue;
    const quantity = quantities.get(`${posting.lotId}|${posting.accountId}`);
    if (quantity === undefined || quantity - posting.quantityDelta < 0) {
      throw new ReceivingError("STOCK_REVERSAL_UNAVAILABLE");
    }
  }
}

export async function correct(
  command: CorrectionCommand,
  ports: CorrectionPorts,
): Promise<CorrectionOutcome> {
  const decision = await ports.authority.decide({
    actorId: command.actorId,
    businessId: command.businessId,
    venueId: command.venueId,
    required: ["can_correct"],
  });
  if (!decision.allowed) throw new ReceivingError("STOCK_PERMISSION_DENIED");

  const outcome = await ports.ledger.commitReceipt({
    businessId: command.businessId,
    venueId: command.venueId,
    operationKey: command.operationKey,
    command: canonicalCorrectionCommand(command),
    payloadSha256: hashCanonicalPayload(canonicalCorrectionPayload(command, command.actorId)),
  });
  return interpretCommitOutcome(outcome);
}
