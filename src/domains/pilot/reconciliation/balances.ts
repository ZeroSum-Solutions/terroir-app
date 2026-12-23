import { micros, ReconciliationError, type Balance, type ReconciliationInput } from "./contract";
import { afterCutoff, atOrBeforeOpening, compare, inWindow, type Evidence } from "./evidence";
import { suggest } from "./explain";

type Movement = ReconciliationInput["movements"][number];
type Observation = ReconciliationInput["observations"][number];
export type Rows = Map<string, Balance>;
/** IDs of rows whose presence withholds a candidate. They feed the result. */
export type Cited = Set<string>;

function effect(row: Balance, id: string, kind: Balance["effects"][number]["kind"],
  commercialDeltaMl: number, physicalDeltaMl: number,
  links: { reversesId?: string; documentsId?: string } = {}) {
  row.effects.push({
    id, kind, commercialDeltaMl, physicalDeltaMl,
    reversesId: links.reversesId ?? null, documentsId: links.documentsId ?? null,
  });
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

function applyTransfer(evidence: Evidence, row: Balance, movement: Extract<Movement, { kind: "transfer_in" }>) {
  const { window } = evidence;
  const delta = movementDelta(movement, row.packageVolumeMl);
  const booked = inWindow(window, movement.occurredAt);
  // An inbound booking is expected at the destination. Only confirmed receipt
  // puts it in physical custody. Each side applies in its own window.
  const arrived = movement.receivedAt !== null && inWindow(window, movement.receivedAt);
  if (booked || arrived) effect(row, movement.id, "transfer_in", booked ? delta : 0, arrived ? delta : 0);
  if (booked && !arrived) suggest(row, "transfer_not_received", -delta, movement.id);
  if (!booked && arrived) suggest(row, "transfer_booked_in_earlier_window", delta, movement.id);
}

function activeAt(undos: Evidence["undos"], instant: bigint, pourId: string) {
  const undo = undos.get(pourId);
  return undo === undefined || micros(undo.occurredAt) > instant;
}

function activeAtCutoff(evidence: Evidence, pourId: string) {
  return activeAt(evidence.undos, evidence.window.cutoff, pourId);
}

/** A comp in the window whose bound pour falls in another window names that difference. */
function compTiming(evidence: Evidence, row: Balance, pourId: string, quantityMl: number, compId: string,
  cited: Cited) {
  const { window, events, undos } = evidence;
  const pour = events.get(pourId)!;
  const undo = undos.get(pourId);
  if (afterCutoff(window, pour.occurredAt)) {
    if (undo) cited.add(undo.id);
    else suggest(row, "pour_after_cutoff", quantityMl, compId, pourId);
  } else if (atOrBeforeOpening(window, pour.occurredAt)) {
    if (!activeAtCutoff(evidence, pourId)) cited.add(undo!.id);
    else suggest(row, "pour_in_earlier_window", quantityMl, compId, pourId);
  }
}

export function applyMovements(evidence: Evidence, rows: Rows, cited: Cited) {
  const { input, window, movements, reversals } = evidence;
  for (const movement of input.movements) {
    const row = rows.get(movement.packageId);
    if (!row) continue;
    const { id, kind } = movement;
    const volume = row.packageVolumeMl;
    const reversal = reversals.get(id);
    if (kind === "transfer_in") {
      applyTransfer(evidence, row, movement);
      continue;
    }
    if (afterCutoff(window, movement.occurredAt)) {
      // A late receipt that was itself reversed later is not offered.
      if (kind === "receive" && reversal) cited.add(reversal.id);
      else if (kind === "receive") suggest(row, "late_receipt", movement.packageCount * volume, id);
      continue;
    }
    if (!inWindow(window, movement.occurredAt)) continue;
    if (kind === "reverse") {
      const target = movements.get(movement.reversesMovementId)!;
      const delta = -movementDelta(target, volume);
      effect(row, id, kind, delta, delta, { reversesId: target.id });
      // The opening count may already exclude what the original booked.
      if (atOrBeforeOpening(window, target.occurredAt)) {
        suggest(row, "reversal_of_earlier_window", -delta, id, target.id);
      }
      continue;
    }
    if ((kind === "waste" || kind === "breakage" || kind === "comp") && movement.physicalEventId) {
      // A waste event deducts both balances itself. A pour deducts only the
      // physical one, so a comp bound to it is the glass's commercial use.
      const poured = evidence.events.get(movement.physicalEventId)!.kind === "pour";
      effect(row, id, kind, poured ? -movement.quantityMl : 0, 0, { documentsId: movement.physicalEventId });
      if (poured) compTiming(evidence, row, movement.physicalEventId, movement.quantityMl, id, cited);
      continue;
    }
    const delta = movementDelta(movement, volume);
    effect(row, id, kind, delta, delta);
    if (kind === "receive" && reversal && afterCutoff(window, reversal.occurredAt)) {
      suggest(row, "receipt_reversed_after_cutoff", -delta, id, reversal.id);
    }
  }
}


/** A sale whose linked pour falls in another window names that difference. */
function saleTiming(evidence: Evidence, row: Balance, sale: Observation, cited: Cited) {
  const { window, events, undos, bySale } = evidence;
  const link = bySale.get(sale.id);
  if (!link) return;
  const pour = events.get(link.physicalEventId)!;
  const undo = undos.get(pour.id);
  const ids = [sale.id, pour.id, link.id];
  if (afterCutoff(window, pour.occurredAt)) {
    if (undo) cited.add(undo.id);
    else suggest(row, "pour_after_cutoff", sale.quantityMl, ...ids);
  } else if (atOrBeforeOpening(window, pour.occurredAt) && !afterCutoff(window, link.linkedAt)) {
    if (!activeAtCutoff(evidence, pour.id)) cited.add(undo!.id);
    else suggest(row, "pour_in_earlier_window", sale.quantityMl, ...ids);
  }
}

/**
 * A void or refund either recorded wine that left with no sale (negative) or
 * gives back a deducted sale whose wine stayed (positive). The positive side
 * needs such a sale: same package, at least the same ml, at or before the
 * void, not linked at cutoff to an active pour, each sale used once across
 * prior and current windows.
 */
function pairReturns(evidence: Evidence, cited: Cited): Map<string, string> {
  const { input, window, bySale, undos } = evidence;
  const statuses = input.observations
    .filter(row => row.financialStatus !== "sale" && !afterCutoff(window, row.occurredAt))
    .sort((a, b) => Number(micros(a.occurredAt) - micros(b.occurredAt)) || compare(a.id, b.id));
  const sales = input.observations
    .filter(row => row.financialStatus === "sale" && !afterCutoff(window, row.occurredAt))
    .sort((a, b) => Number(micros(b.occurredAt) - micros(a.occurredAt)) || compare(a.id, b.id));
  const pairs = new Map<string, string>();
  const priorUsed = new Map<string, string>();
  const used = new Set<string>();
  const eligibleAt = (sale: Observation, at: bigint) => {
    const link = bySale.get(sale.id);
    return !link || micros(link.linkedAt) > at || !activeAt(undos, at, link.physicalEventId);
  };
  for (const status of statuses) {
    const current = inWindow(window, status.occurredAt);
    const statusAt = micros(status.occurredAt);
    const at = current ? window.cutoff : statusAt;
    for (const sale of sales) {
      if (sale.packageId !== status.packageId || sale.quantityMl < status.quantityMl
        || micros(sale.occurredAt) > statusAt || !eligibleAt(sale, at)) continue;
      if (used.has(sale.id)) {
        if (current) {
          const priorStatusId = priorUsed.get(sale.id);
          if (priorStatusId) cited.add(priorStatusId);
        }
        continue;
      }
      used.add(sale.id);
      if (current) pairs.set(status.id, sale.id);
      else priorUsed.set(sale.id, status.id);
      break;
    }
  }
  return pairs;
}

/**
 * Expected uses commercial consumption because the recipe predicts what
 * should have left. POS remains evidence only (stockEffect "none").
 * Linked and unlinked sales debit commercial only. Active pours, matched or
 * unmatched, debit physical only. A link is evidence, never another debit.
 * Void/refund statuses affect neither balance and cannot restore a sale.
 * Undo offsets a pour only physically, leaving even a reversed link's sale
 * intact. Physical waste and its undo affect both as documented losses.
 * A comp bound to a pour debits commercial only, like a linked sale.
 */
export function applyConsumption(evidence: Evidence, rows: Rows, cited: Cited) {
  const { input, window, events, observations, comps } = evidence;
  const matched = new Map<string, ReconciliationInput["links"][number]>();
  for (const link of input.links) {
    if (!inWindow(window, link.linkedAt)) continue;
    const pour = events.get(link.physicalEventId)!;
    matched.set(pour.id, link);
    rows.get(pour.packageId)?.links.push({ ...link, reversed: !activeAtCutoff(evidence, pour.id) });
  }
  const pairs = pairReturns(evidence, cited);
  for (const observation of input.observations) {
    // Economic time, not import time. A backfill changes the review hash.
    if (!inWindow(window, observation.occurredAt)) continue;
    const { id, packageId, financialStatus, quantityMl, possibleDuplicateOf } = observation;
    const row = rows.get(packageId);
    if (!row) continue;
    effect(row, id, financialStatus, financialStatus === "sale" ? -quantityMl : 0, 0);
    if (financialStatus === "sale") saleTiming(evidence, row, observation, cited);
    if (financialStatus !== "sale") suggest(row, "void_or_refund", -quantityMl, id);
    const sale = pairs.get(id);
    if (sale) suggest(row, "void_or_refund", quantityMl, id, sale);
    if (possibleDuplicateOf) suggest(row, "duplicate_import", quantityMl, id, possibleDuplicateOf);
  }
  for (const event of input.events) {
    if (!inWindow(window, event.occurredAt)) continue;
    const { id, packageId, kind, quantityMl } = event;
    const row = rows.get(packageId);
    if (!row) continue;
    if (kind === "undo") {
      const target = events.get(event.reversesEventId)!;
      const commercial = target.kind === "waste" ? quantityMl : 0;
      effect(row, id, kind, commercial, quantityMl, { reversesId: target.id });
      // The opening count left an ended bottle out, so its return explains no shortage.
      const leftOut = target.kind !== "undo" && target.endedBottle;
      if (commercial && !leftOut && atOrBeforeOpening(window, target.occurredAt)) {
        suggest(row, "reversal_of_earlier_window", -commercial, id, target.id);
      }
      continue;
    }
    effect(row, id, kind, kind === "waste" ? -quantityMl : 0, -quantityMl);
    if (kind !== "pour" || !activeAtCutoff(evidence, id)) continue;
    const link = matched.get(id);
    const sale = link && observations.get(link.observationId)!;
    // A comp recorded by cutoff explains its pour: in this window it is the
    // pour's commercial use, in an earlier one a timing difference. A comp
    // after cutoff is evidence only. A comped pour is never linked to a sale.
    const comp = comps.get(id);
    if (comp && !afterCutoff(window, comp.occurredAt)) {
      if (atOrBeforeOpening(window, comp.occurredAt)) suggest(row, "comp_in_earlier_window", -quantityMl, id, comp.id);
      continue;
    }
    if (!link) suggest(row, "unmatched_pour", -quantityMl, id);
    else if (sale && atOrBeforeOpening(window, sale.occurredAt)) {
      suggest(row, "sale_in_earlier_window", -quantityMl, id, sale.id, link.id);
    }
  }
}
