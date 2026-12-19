import { posSourceFamily } from "../pos/mapping-source-family";
import {
  micros, ReconciliationError, reconciliationInputSchema, type ReconciliationInput,
} from "./contract";

export function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function byId<T extends { id: string }>(rows: T[]) {
  return new Map(rows.map(row => [row.id, row]));
}

// Strict parsing fixes field order. Coalesce identical rows from overlapping
// pages, but refuse to choose between different payloads for the same ID.
function unique<T>(rows: T[], key: (row: T) => string): T[] {
  const seen = new Map<string, T>();
  for (const row of rows) {
    const old = seen.get(key(row));
    if (old && JSON.stringify(old) !== JSON.stringify(row)) {
      throw new ReconciliationError("conflicting_identity");
    }
    seen.set(key(row), row);
  }
  return [...seen.values()].sort((a, b) => compare(key(a), key(b)));
}

function canonicalInput(raw: unknown) {
  const parsed = reconciliationInputSchema.safeParse(raw);
  if (!parsed.success) throw new ReconciliationError("invalid_input");
  const data = parsed.data;
  for (const item of data.packages) item.count.eventIds.sort();
  const id = (row: { id: string }) => row.id;
  const input = {
    ...data,
    packages: unique(data.packages, item => item.packageId),
    movements: unique(data.movements, id),
    observations: unique(data.observations, id),
    unmapped: unique(data.unmapped, id),
    events: unique(data.events, id),
    links: unique(data.links, id),
  };
  const ids = [
    ...input.packages.flatMap(item => item.count.eventIds),
    ...input.movements.map(id), ...input.observations.map(id), ...input.unmapped.map(id),
    ...input.events.map(id), ...input.links.map(id),
    ...input.unmapped.flatMap(line => line.hint ? [line.hint.id] : []),
  ];
  if (new Set(ids).size !== ids.length) throw new ReconciliationError("conflicting_identity");
  return input;
}

function checkSales(input: ReconciliationInput, cutoff: bigint) {
  const observations = byId(input.observations);
  const revisions = new Map<string, string>();
  for (const row of [...input.observations, ...input.unmapped]) {
    if (micros(row.occurredAt) > cutoff) continue;
    const source = JSON.stringify([posSourceFamily(row.sourceSystem), row.sourceEventId]);
    const previous = revisions.get(source);
    // Revisions are opaque. Neither occurrence nor import order selects a winner.
    if (previous === row.sourceRevision) throw new ReconciliationError("duplicate_revision");
    if (previous !== undefined) throw new ReconciliationError("ambiguous_revision");
    revisions.set(source, row.sourceRevision);
  }
  for (const row of input.observations) {
    if (!row.possibleDuplicateOf) continue;
    const other = observations.get(row.possibleDuplicateOf);
    if (!other || other.possibleDuplicateOf || other.packageId !== row.packageId
      || other.quantityMl !== row.quantityMl || other.financialStatus !== "sale"
      || row.financialStatus !== "sale" || micros(other.occurredAt) > micros(row.occurredAt)) {
      throw new ReconciliationError("invalid_duplicate");
    }
  }
  return observations;
}

export function prepareEvidence(raw: unknown) {
  const input = canonicalInput(raw);
  const cutoff = micros(input.cutoff);
  const packages = new Map(input.packages.map(item => [item.packageId, item]));
  for (const item of input.packages) {
    // Count events are effective at session cutoff, even if committed later.
    if (micros(item.count.countedAt) !== cutoff) throw new ReconciliationError("count_cutoff_mismatch");
  }
  for (const row of [...input.movements, ...input.events, ...input.observations,
    ...input.unmapped.flatMap(line => line.hint ? [line.hint] : [])]) {
    if (!packages.has(row.packageId)) throw new ReconciliationError("unknown_package");
  }

  const movements = byId(input.movements);
  const reversed = new Set<string>();
  for (const row of input.movements) {
    if (row.kind === "transfer_in" && row.receivedAt && micros(row.receivedAt) < micros(row.occurredAt)) {
      throw new ReconciliationError("invalid_transfer");
    }
    if (row.kind !== "reverse") continue;
    const target = movements.get(row.reversesMovementId);
    if (!target || (target.kind !== "receive" && target.kind !== "correction")
      || target.packageId !== row.packageId || reversed.has(target.id)
      || micros(row.occurredAt) < micros(target.occurredAt)) {
      throw new ReconciliationError("invalid_reversal");
    }
    reversed.add(target.id);
  }

  const events = byId(input.events);
  const bottles = new Map<string, string>();
  const undos = new Map<string, bigint>();
  for (const event of input.events) {
    const previous = bottles.get(event.bottleId);
    if ((previous && previous !== event.packageId)
      || event.quantityMl > packages.get(event.packageId)!.packageVolumeMl) {
      throw new ReconciliationError("invalid_bottle");
    }
    bottles.set(event.bottleId, event.packageId);
    if (event.kind !== "undo") continue;
    const target = events.get(event.reversesEventId);
    if (!target || target.kind === "undo" || target.bottleId !== event.bottleId
      || event.quantityMl !== target.quantityMl || undos.has(target.id)
      || micros(event.occurredAt) < micros(target.occurredAt)) {
      throw new ReconciliationError("invalid_reversal");
    }
    undos.set(target.id, micros(event.occurredAt));
  }

  const observations = checkSales(input, cutoff);
  const sales = new Set<string>();
  const pours = new Set<string>();
  for (const link of input.links) {
    const sale = observations.get(link.observationId);
    const pour = events.get(link.physicalEventId);
    const linked = micros(link.linkedAt);
    const undo = undos.get(link.physicalEventId);
    if (!sale || sale.financialStatus !== "sale" || !pour || pour.kind !== "pour"
      || sale.packageId !== pour.packageId || sale.quantityMl !== pour.quantityMl
      || sales.has(sale.id) || pours.has(pour.id) || linked < micros(pour.occurredAt)
      || linked < micros(sale.recordedAt) || linked < micros(sale.occurredAt)
      || (undo !== undefined && undo < linked)) {
      throw new ReconciliationError("invalid_link");
    }
    sales.add(sale.id);
    pours.add(pour.id);
  }
  return { input, cutoff, movements, events, undos };
}
