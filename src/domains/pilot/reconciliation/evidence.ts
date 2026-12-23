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

export type Window = { opening: bigint; cutoff: bigint };
/** Exclusive start, inclusive end. */
export function inWindow(window: Window, value: string) {
  const at = micros(value);
  return at > window.opening && at <= window.cutoff;
}
export function atOrBeforeOpening(window: Window, value: string) {
  return micros(value) <= window.opening;
}
export function afterCutoff(window: Window, value: string) {
  return micros(value) > window.cutoff;
}

/** The match of a sale whose pour came after the cutoff and still stands: its wine left later, so nothing else explains it. */
export function pouredAfterCutoff({ window, events, undos, bySale }: Pick<Evidence, "window" | "events" | "undos" | "bySale">, saleId: string) {
  const link = bySale.get(saleId);
  return link && afterCutoff(window, events.get(link.physicalEventId)!.occurredAt) && !undos.has(link.physicalEventId) ? link : null;
}

/** Whether a pour still stood at an instant: it was never undone, or only later. */
export function activeAt(undos: ReadonlyMap<string, { occurredAt: string }>, instant: bigint, pourId: string) {
  const undo = undos.get(pourId);
  return undo === undefined || micros(undo.occurredAt) > instant;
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

type Line = ReconciliationInput["observations"][number] | ReconciliationInput["unmapped"][number];
export type AmbiguousGroup = { reason: "ambiguous_revision"; evidenceIds: string[]; packageIds: string[] };

/**
 * Revisions are opaque. Neither occurrence nor import order selects a winner.
 * A source line with several revisions, any of them inside the window, makes
 * the packages its revisions map to unavailable. A line that maps to no
 * package is reported at venue level and blocks nothing. `revised` names every
 * version of a line that has several, at any date: which one is true is unknown.
 */
function checkRevisions(input: ReconciliationInput, window: Window) {
  const groups = new Map<string, Line[]>();
  for (const row of [...input.observations, ...input.unmapped]) {
    const source = JSON.stringify([posSourceFamily(row.sourceSystem), row.sourceEventId]);
    const lines = groups.get(source);
    if (lines) lines.push(row);
    else groups.set(source, [row]);
  }
  const ambiguous: AmbiguousGroup[] = [];
  const revised = new Map<string, string[]>();
  for (const rows of groups.values()) {
    if (rows.length > 1) {
      const versions = rows.map(item => item.id);
      for (const id of versions) revised.set(id, versions);
    }
    if (!rows.some(row => inWindow(window, row.occurredAt))) continue;
    const revisions = new Set(rows.map(row => row.sourceRevision));
    if (revisions.size !== rows.length) throw new ReconciliationError("duplicate_revision");
    if (revisions.size === 1) continue;
    const packageIds = new Set(rows.flatMap(row => "packageId" in row ? [row.packageId] : []));
    ambiguous.push({ reason: "ambiguous_revision", evidenceIds: rows.map(row => row.id).sort(), packageIds: [...packageIds].sort() });
  }
  return { revised, ambiguous: ambiguous.sort((a, b) => compare(a.evidenceIds[0], b.evidenceIds[0])) };
}

function checkDuplicates(input: ReconciliationInput) {
  const observations = byId(input.observations);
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

function checkMovements(input: ReconciliationInput) {
  const movements = byId(input.movements);
  const reversals = new Map<string, ReconciliationInput["movements"][number]>();
  for (const row of input.movements) {
    if (row.kind === "transfer_in" && row.receivedAt && micros(row.receivedAt) < micros(row.occurredAt)) {
      throw new ReconciliationError("invalid_transfer");
    }
    if (row.kind !== "reverse") continue;
    const target = movements.get(row.reversesMovementId);
    if (!target || (target.kind !== "receive" && target.kind !== "correction")
      || target.packageId !== row.packageId || reversals.has(target.id)
      || micros(row.occurredAt) < micros(target.occurredAt)) {
      throw new ReconciliationError("invalid_reversal");
    }
    reversals.set(target.id, row);
  }
  return { movements, reversals };
}

function checkEvents(input: ReconciliationInput, volumes: Map<string, number>) {
  const events = byId(input.events);
  const bottles = new Map<string, string>();
  const undos = new Map<string, ReconciliationInput["events"][number]>();
  for (const event of input.events) {
    const previous = bottles.get(event.bottleId);
    if ((previous && previous !== event.packageId) || event.quantityMl > volumes.get(event.packageId)!) {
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
    undos.set(target.id, event);
  }
  // A bound loss documents one physical event of the same package and ml: a
  // waste event, or for a comp served as a glass, the pour that served it.
  const bound = new Set<string>();
  const comps = new Map<string, ReconciliationInput["movements"][number]>();
  for (const row of input.movements) {
    if (row.kind !== "waste" && row.kind !== "breakage" && row.kind !== "comp") continue;
    if (row.physicalEventId === null) continue;
    const event = events.get(row.physicalEventId);
    if (!event || (event.kind !== "waste" && (event.kind !== "pour" || row.kind !== "comp"))
      || event.packageId !== row.packageId || event.quantityMl !== row.quantityMl || bound.has(event.id)) {
      throw new ReconciliationError("invalid_loss_binding");
    }
    bound.add(event.id);
    if (event.kind === "pour") comps.set(event.id, row);
  }
  return { events, undos, comps };
}

function checkLinks(input: ReconciliationInput, evidence: ReturnType<typeof checkEvents>,
  observations: ReturnType<typeof checkDuplicates>) {
  const { events, undos, comps } = evidence;
  const bySale = new Map<string, ReconciliationInput["links"][number]>();
  const byPour = new Map<string, ReconciliationInput["links"][number]>();
  for (const link of input.links) {
    const sale = observations.get(link.observationId);
    const pour = events.get(link.physicalEventId);
    const linked = micros(link.linkedAt);
    const undo = undos.get(link.physicalEventId);
    if (!sale || sale.financialStatus !== "sale" || !pour || pour.kind !== "pour"
      || sale.packageId !== pour.packageId || sale.quantityMl !== pour.quantityMl
      || bySale.has(sale.id) || byPour.has(pour.id) || linked < micros(pour.occurredAt)
      || linked < micros(sale.recordedAt) || linked < micros(sale.occurredAt)
      || (undo !== undefined && micros(undo.occurredAt) < linked)) {
      throw new ReconciliationError("invalid_link");
    }
    // A comped glass was not sold: a sale linked to it would deduct it twice.
    if (comps.has(pour.id)) throw new ReconciliationError("invalid_loss_binding");
    bySale.set(sale.id, link);
    byPour.set(pour.id, link);
  }
  return { bySale, byPour };
}

export function prepareEvidence(raw: unknown) {
  const input = canonicalInput(raw);
  const window = { opening: micros(input.openingAt), cutoff: micros(input.cutoff) };
  if (window.opening >= window.cutoff) throw new ReconciliationError("invalid_window");
  const volumes = new Map(input.packages.map(item => [item.packageId, item.packageVolumeMl]));
  for (const item of input.packages) {
    // Count events are effective at session cutoff, even if committed later.
    if (micros(item.count.countedAt) !== window.cutoff) throw new ReconciliationError("count_cutoff_mismatch");
  }
  for (const row of [...input.movements, ...input.events, ...input.observations,
    ...input.unmapped.flatMap(line => line.hint ? [line.hint] : [])]) {
    if (!volumes.has(row.packageId)) throw new ReconciliationError("unknown_package");
  }
  const physical = checkEvents(input, volumes);
  const observations = checkDuplicates(input);
  return {
    input, window, observations, ...physical, ...checkMovements(input),
    ...checkLinks(input, physical, observations),
    ...checkRevisions(input, window),
  };
}
export type Evidence = ReturnType<typeof prepareEvidence>;
