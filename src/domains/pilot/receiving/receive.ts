import { hashCanonicalPayload } from "./canonical-json";
import { ReceivingError } from "./errors";
import type { CommitOutcome, OperationResult, StockLedgerPort } from "./ledger-port";
import { canonicalCommand, canonicalPayload } from "./receipt-command";
import type { ReceiveCommand } from "./receipt-command";
import type { AuthorityPort, PilotScope, ReceivingCapability } from "./types";

/**
 * Acceptance cases 2 and 3: commit one receipt through the ledger's RPC.
 *
 * `public.pilot_commit_receipt` owns the transaction: it rechecks the grant,
 * locks the tenant, venue, accounts and balances, detects replay and conflict
 * against `stock_operations` (0153 lines 565-571), and mints every identifier
 * and timestamp. The domain's job is to decide authority, prove the commanded
 * volume matches when available, build the canonical command and its hash, call the RPC
 * once, and interpret what came back. It writes no rows and invents no ids.
 */

export type ReceivePorts = {
  ledger: StockLedgerPort;
  authority: AuthorityPort;
};

/**
 * Idempotent success. `committed` does not claim this call did the writing: a
 * retry of the same key and payload returns the same result the first call
 * produced, and the ledger exposes no way to tell the two apart.
 */
export type ReceiveOutcome = {
  status: "committed";
  result: OperationResult;
};

/** A costed receive needs cost entry AND cost visibility on the same grant. */
export function capabilitiesFor(command: ReceiveCommand): ReceivingCapability[] {
  return command.cost === null
    ? ["can_receive"]
    : ["can_receive", "enter_cost", "view_cost"];
}

/** Turns the RPC's answer into the domain's, raising on conflict. */
export function interpretCommitOutcome(outcome: CommitOutcome): ReceiveOutcome {
  if (outcome.status === "conflict") throw new ReceivingError("STOCK_OPERATION_CONFLICT");
  return { status: "committed", result: outcome.result };
}

export async function receive(
  command: ReceiveCommand,
  ports: ReceivePorts,
): Promise<ReceiveOutcome> {
  const scope: PilotScope = { businessId: command.businessId, venueId: command.venueId };

  const decision = await ports.authority.decide({
    actorId: command.actorId,
    businessId: command.businessId,
    venueId: command.venueId,
    required: capabilitiesFor(command),
  });
  if (!decision.allowed) throw new ReceivingError("STOCK_PERMISSION_DENIED");

  // The ledger reads the stored volume from the package itself; the command's
  // figure is the operator's review of it, never the value written.
  const target = await ports.ledger.resolveReceiveTarget(scope, command.packageId);
  // Approval may have expired or been withdrawn since a successful commit.
  // The RPC checks replay before approval validity and rejects fresh writes.
  if (target !== null && target.packageVolumeMl !== command.packageVolumeMl) {
    throw new ReceivingError("STOCK_COMMAND_INVALID");
  }

  const outcome = await ports.ledger.commitReceipt({
    businessId: command.businessId,
    venueId: command.venueId,
    operationKey: command.operationKey,
    command: canonicalCommand(command),
    payloadSha256: hashCanonicalPayload(canonicalPayload(command)),
  });
  return interpretCommitOutcome(outcome);
}
