import { createHash } from "node:crypto";
import {
  micros, ReconciliationError, reconciliationResultSchema,
  type Balance, type ReconciliationInput, type ReconciliationResult,
} from "./contract";
import { prepareEvidence } from "./evidence";
import { explain, suggest } from "./explain";

type Package = ReconciliationInput["packages"][number];
type Movement = ReconciliationInput["movements"][number];

function start({ opening, count, ...identity }: Package): Balance {
  // int4 package counts × at most 30,000 ml plus int4 open ml fit exactly.
  const openingMl = opening.sealedPackageCount * identity.packageVolumeMl + opening.openMl;
  const countedMl = count.sealedPackageCount * identity.packageVolumeMl + count.openMl;
  return {
    ...identity, count, openingMl, countedMl,
    commercialMl: openingMl, physicalMl: openingMl, expectedMl: 0, varianceMl: 0,
    effects: [], links: [], candidates: [], unexplainedMl: 0,
  };
}

function effect(row: Balance, id: string, kind: Balance["effects"][number]["kind"],
  commercialDeltaMl: number, physicalDeltaMl: number, reversesId: string | null = null) {
  row.effects.push({ id, kind, commercialDeltaMl, physicalDeltaMl, reversesId });
}

function movementDelta(movement: Movement, volume: number): number {
  switch (movement.kind) {
    case "receive":
    case "transfer_in": return movement.packageCount * volume;
    case "transfer_out": return -movement.packageCount * volume;
    case "correction": return movement.deltaMl;
    case "reverse": throw new ReconciliationError("invalid_reversal");
    default: return -movement.quantityMl;
  }
}

type Evidence = ReturnType<typeof prepareEvidence>;
type Rows = Map<string, Balance>;

function applyMovements({ input, cutoff, movements }: Evidence, rows: Rows) {
  for (const movement of input.movements) {
    const row = rows.get(movement.packageId)!;
    const { id, kind } = movement;
    const volume = row.packageVolumeMl;
    if (micros(movement.occurredAt) > cutoff) {
      if (kind === "receive") suggest(row, "late_receipt", movement.packageCount * volume, id);
      continue;
    }
    const delta = kind === "reverse"
      ? -movementDelta(movements.get(movement.reversesMovementId)!, volume)
      : movementDelta(movement, volume);
    // An inbound booking is expected at the destination. Only confirmed
    // receipt puts it in physical custody. No additional receipt posting.
    if (kind === "transfer_in" && (!movement.receivedAt || micros(movement.receivedAt) > cutoff)) {
      effect(row, id, kind, delta, 0);
      suggest(row, "transfer_not_received", -delta, id);
    } else {
      effect(row, id, kind, delta, delta, kind === "reverse" ? movement.reversesMovementId : null);
    }
  }
}

/**
 * Expected uses commercial consumption because the recipe predicts what
 * should have left. POS remains evidence only (stockEffect "none").
 * Linked and unlinked sales debit commercial only. Active pours, matched or
 * unmatched, debit physical only. A link is evidence, never another debit.
 * Void/refund statuses affect neither balance and cannot restore a sale.
 * Undo offsets a pour only physically, leaving even a reversed link's sale
 * intact. Physical waste and its undo affect both as documented losses.
 */
function applyConsumption({ input, cutoff, events, undos }: Evidence, rows: Rows) {
  const matched = new Set<string>();
  for (const link of input.links) {
    if (micros(link.linkedAt) > cutoff) continue;
    const pour = events.get(link.physicalEventId)!;
    const undo = undos.get(pour.id);
    rows.get(pour.packageId)!.links.push({ ...link, reversed: undo !== undefined && undo <= cutoff });
    matched.add(pour.id);
  }
  for (const observation of input.observations) {
    // Economic time, not import time. A backfill changes the review hash.
    if (micros(observation.occurredAt) > cutoff) continue;
    const { id, packageId, financialStatus, quantityMl, possibleDuplicateOf } = observation;
    const row = rows.get(packageId)!;
    effect(row, id, financialStatus, financialStatus === "sale" ? -quantityMl : 0, 0);
    if (financialStatus !== "sale") suggest(row, "void_or_refund", -quantityMl, id);
    if (possibleDuplicateOf) suggest(row, "duplicate_import", quantityMl, id, possibleDuplicateOf);
  }
  for (const event of input.events) {
    if (micros(event.occurredAt) > cutoff) continue;
    const { id, packageId, kind, quantityMl } = event;
    const row = rows.get(packageId)!;
    const target = kind === "undo" ? events.get(event.reversesEventId)! : event;
    const delta = kind === "undo" ? quantityMl : -quantityMl;
    effect(row, id, kind, target.kind === "waste" ? delta : 0, delta, kind === "undo" ? target.id : null);
    const undo = undos.get(id);
    if (kind === "pour" && !matched.has(id) && (undo === undefined || undo > cutoff)) {
      suggest(row, "unmatched_pour", -quantityMl, id);
    }
  }
}

function exact(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new ReconciliationError("unsafe_total");
  return result;
}

/** The adapter supplies one scoped window after opening, including referenced
 * originals. Include movements through cutoff, plus late receipts as evidence only. */
export function reconcile(raw: unknown): ReconciliationResult {
  const evidence = prepareEvidence(raw);
  const { input, cutoff } = evidence;
  const rows = new Map(input.packages.map(item => [item.packageId, start(item)]));
  applyMovements(evidence, rows);
  applyConsumption(evidence, rows);
  const unmapped = input.unmapped.filter(line => micros(line.occurredAt) <= cutoff);
  for (const { id, financialStatus, hint } of unmapped) {
    if (financialStatus === "sale" && hint) {
      suggest(rows.get(hint.packageId)!, "unmapped_sale", -hint.quantityMl, id, hint.id);
    }
  }
  for (const row of rows.values()) {
    let commercial = BigInt(row.openingMl);
    let physical = commercial;
    for (const item of row.effects) {
      commercial += BigInt(item.commercialDeltaMl);
      physical += BigInt(item.physicalDeltaMl);
    }
    row.commercialMl = exact(commercial);
    row.physicalMl = exact(physical);
    row.expectedMl = row.commercialMl;
    row.varianceMl = exact(BigInt(row.countedMl) - commercial);
  }
  const balances = [...rows.values()];
  explain(balances);
  const inputSha256 = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return reconciliationResultSchema.parse({
    scope: input.scope, cutoff: input.cutoff, inputSha256, rows: balances, unmapped,
  });
}
