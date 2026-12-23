import { createHash } from "node:crypto";
import { posSourceFamily } from "../pos/mapping-source-family";
import type { ReconciliationResult } from "./contract";
import type { Evidence } from "./evidence";

/** Every row ID the result states, cites or links. */
function citedIds(result: Omit<ReconciliationResult, "inputSha256">, extra: Set<string>) {
  const ids = new Set(extra);
  for (const row of result.rows) {
    if (row.status === "unavailable") {
      for (const id of row.evidenceIds) ids.add(id);
      continue;
    }
    for (const item of row.effects) {
      for (const id of [item.id, item.reversesId, item.documentsId]) if (id) ids.add(id);
    }
    for (const link of row.links) for (const id of [link.id, link.observationId, link.physicalEventId]) ids.add(id);
    for (const item of row.candidates) for (const id of item.evidenceIds) ids.add(id);
  }
  for (const item of result.exceptions) for (const id of item.evidenceIds) ids.add(id);
  for (const line of result.unmapped) ids.add(line.id);
  return ids;
}

/**
 * Pin exactly what feeds the result: tenant, venue, window, packages with
 * opening and count, and every row that applies an effect, is cited as
 * evidence or withholds a candidate. Only fields that feed numbers,
 * classification or evidence IDs are kept. Instants are already canonical.
 * The acting person, source references, provenance and recording times are not.
 */
export function inputSha256(evidence: Evidence, result: Omit<ReconciliationResult, "inputSha256">,
  extra: Set<string>, withheldSwaps: string[]) {
  const { input } = evidence;
  const ids = citedIds(result, extra);
  const cited = <T extends { id: string }>(rows: T[]) => rows.filter(row => ids.has(row.id));
  const pinned = {
    tenantId: input.scope.tenantId, venueId: input.scope.venueId,
    openingAt: input.openingAt, cutoff: input.cutoff,
    packages: input.packages,
    movements: cited(input.movements),
    observations: cited(input.observations).map(row => ({
      id: row.id, packageId: row.packageId, sourceFamily: posSourceFamily(row.sourceSystem),
      sourceEventId: row.sourceEventId, sourceRevision: row.sourceRevision,
      quantityMl: row.quantityMl, financialStatus: row.financialStatus,
      occurredAt: row.occurredAt, possibleDuplicateOf: row.possibleDuplicateOf,
      // Kept only where it withheld a pairing, so it never changes any other hash.
      ...(row.returnable === false && extra.has(row.id) ? { returnable: false } : {}),
      ...(row.disputed && extra.has(row.id) ? { disputed: true } : {}),
    })),
    // Echoed in full in the result.
    unmapped: cited(input.unmapped),
    events: cited(input.events).map(({ bottleId: _bottle, ...row }) => row),
    links: cited(input.links),
    // Present only when a package left out, or one with an unclear refund or match, withheld a swap.
    ...(withheldSwaps.length > 0 ? { withheldSwaps } : {}),
  };
  return createHash("sha256").update(JSON.stringify(pinned)).digest("hex");
}
