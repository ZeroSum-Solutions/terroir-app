import { z } from "zod";

import { posSourceFamily } from "@/domains/pilot/pos/mapping-source-family";
import { canonicalInstant, micros, type ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import type { CountLines } from "./evidence-index";
import {
  ReconciliationReadError,
  type LotHistoryRow,
  type PhysicalEventRow,
  type PosObservationRow,
  type RawLiveWindowData,
} from "./live-window-schemas";
import type { PackageLabelOverride } from "./scoped-reconciliation";

export type PackageCount = {
  packageId: string;
  wineId: string;
  vintageYear: number | null;
  packageVolumeMl: number;
  sealedPackageCount: number;
  openMl: number;
  eventIds: string[];
  countedBottleIds: Set<string>;
  /** Keyed `lot:place`, or `lot` alone for rows recorded without a place. */
  sealedByKey: Map<string, SealedCount>;
};
/** `recordedBefore` is what the records held just before the count, or null when the row does not say. */
export type SealedCount = { counted: number; recordedBefore: number | null };

const remainingSchema = z.object({ remainingMl: z.number().int().min(0).max(30_000) });
const sealedSchema = z.object({ packageCount: z.number().int().min(0).max(1_000_000) });

export function parseInstant(value: string): string {
  if (!Number.isFinite(Date.parse(value))) throw new ReconciliationReadError("reconciliation_read_unavailable");
  return canonicalInstant(value);
}

/** The instant of a number of microseconds, spelled as `parseInstant` spells it. */
export function instantOf(value: bigint): string {
  const thousand = BigInt(1000);
  return `${new Date(Number(value / thousand)).toISOString().slice(0, -1)}${String(value % thousand).padStart(3, "0")}Z`;
}

export function buildLotMeta(lots: readonly LotHistoryRow[]) {
  const byLot = new Map<string, {
    packageId: string; wineId: string; vintageYear: number | null; packageVolumeMl: number;
    wineName: string; producerName: string; receiptId: string; receivedPackages: number;
  }>();
  for (const lot of lots) {
    const line = lot.disposition.line;
    byLot.set(lot.id, {
      packageId: lot.package_id,
      wineId: line.identity_snapshot.wine_id,
      vintageYear: line.identity_snapshot.vintage_year,
      packageVolumeMl: lot.package_volume_ml,
      wineName: line.identity_snapshot.wine_name,
      producerName: line.identity_snapshot.producer_name,
      receiptId: line.receipt_id,
      receivedPackages: line.received_packages,
    });
  }
  return byLot;
}

export function buildLabels(raw: RawLiveWindowData): Record<string, PackageLabelOverride> {
  const labels: Record<string, PackageLabelOverride> = {};
  for (const row of raw.catalog) {
    labels[row.package_id] = { wineName: `${row.producer_name} · ${row.wine_name}` };
  }
  for (const lot of raw.lots) {
    const snap = lot.disposition.line.identity_snapshot;
    labels[lot.package_id] = {
      wineName: `${snap.producer_name} · ${snap.wine_name}`, vintageKind: snap.vintage_kind, ...labels[lot.package_id],
    };
  }
  return labels;
}

/** Aggregates all counted packages for a session across the full venue (never pre-filtered by packageId). */
export function aggregateSessionCounts(
  events: readonly PhysicalEventRow[],
  operationId: string,
  lotMeta: ReturnType<typeof buildLotMeta>,
): Map<string, PackageCount> {
  const byPkg = new Map<string, PackageCount>();
  for (const ev of events) {
    if (ev.operation_id !== operationId || (ev.event_kind !== "count" && ev.event_kind !== "sealed_count")) continue;
    const meta = lotMeta.get(ev.lot_id);
    if (!meta) throw new ReconciliationReadError("reconciliation_read_unavailable");
    const entry = byPkg.get(meta.packageId) ?? {
      packageId: meta.packageId, wineId: meta.wineId, vintageYear: meta.vintageYear,
      packageVolumeMl: meta.packageVolumeMl, sealedPackageCount: 0, openMl: 0, eventIds: [],
      countedBottleIds: new Set<string>(), sealedByKey: new Map<string, SealedCount>(),
    };
    if (ev.event_kind === "sealed_count") {
      const parsed = sealedSchema.safeParse(ev.after_state);
      if (!parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
      entry.sealedPackageCount += parsed.data.packageCount;
      const before = sealedSchema.safeParse(ev.before_state);
      entry.sealedByKey.set(ev.custody_location_id ? `${ev.lot_id}:${ev.custody_location_id}` : ev.lot_id, {
        counted: parsed.data.packageCount, recordedBefore: before.success ? before.data.packageCount : null,
      });
    } else {
      if (!ev.bottle_id) throw new ReconciliationReadError("reconciliation_read_unavailable");
      const parsed = remainingSchema.safeParse(ev.after_state);
      if (!parsed.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
      entry.openMl += parsed.data.remainingMl;
      entry.countedBottleIds.add(ev.bottle_id);
    }
    entry.eventIds.push(ev.id);
    byPkg.set(meta.packageId, entry);
  }
  return byPkg;
}

/** Each count line's own time and quantity, so a count made in parts cites every part as recorded. */
export function buildCountLines(events: readonly PhysicalEventRow[]): CountLines {
  const lines = new Map<string, { occurredAt: string; detail: string }>();
  for (const ev of events) {
    const sealed = ev.event_kind === "sealed_count" ? sealedSchema.safeParse(ev.after_state) : null;
    const open = ev.event_kind === "count" ? remainingSchema.safeParse(ev.after_state) : null;
    const detail = sealed?.success ? `${sealed.data.packageCount} sealed` : open?.success ? `${open.data.remainingMl} ml open` : null;
    if (detail) lines.set(ev.id, { occurredAt: parseInstant(ev.occurred_at), detail });
  }
  return lines;
}

/** Adds the parts of one count. Callers join only parts that share no item. */
export function mergePackageCounts(parts: readonly PackageCount[]): PackageCount {
  const [first, ...rest] = parts;
  return rest.reduce<PackageCount>((sum, part) => ({
    ...sum,
    sealedPackageCount: sum.sealedPackageCount + part.sealedPackageCount,
    openMl: sum.openMl + part.openMl,
    eventIds: [...sum.eventIds, ...part.eventIds],
    countedBottleIds: new Set([...sum.countedBottleIds, ...part.countedBottleIds]),
    sealedByKey: new Map([...sum.sealedByKey, ...part.sealedByKey]),
  }), first);
}

/** Every version of one till record shares this. A version can carry another date or another wine. */
export const tillKey = (row: Pick<PosObservationRow, "source_system" | "source_event_id">) =>
  JSON.stringify([posSourceFamily(row.source_system), row.source_event_id]);

export function buildObservations(
  rows: readonly PosObservationRow[],
  packageIds: ReadonlySet<string>,
  returnsFrom: string,
): ReconciliationInput["observations"] {
  const mine = rows.filter((o) => packageIds.has(o.package_id));
  // Another version of the same till record can name a wine that is not compared here, so the
  // calculation never sees it. Which version is true is unknown, so this one explains nothing.
  const elsewhere = new Set(rows.filter((o) => !packageIds.has(o.package_id)).map(tillKey));
  const from = micros(returnsFrom);
  // Returns from before this instant were not read, so a sale from then may be given back already.
  const tooOld = (o: PosObservationRow) => micros(parseInstant(o.occurred_at)) < from;
  return mine
    .map((o) => ({
      id: o.id, packageId: o.package_id, sourceSystem: o.source_system, sourceEventId: o.source_event_id,
      sourceRevision: o.source_revision, quantityMl: o.quantity_ml, financialStatus: o.financial_status,
      occurredAt: parseInstant(o.occurred_at), recordedAt: parseInstant(o.recorded_at),
      sourceRef: o.source_ref, provenance: o.provenance, possibleDuplicateOf: null,
      ...(o.financial_status === "sale" && elsewhere.has(tillKey(o)) ? { disputed: true as const } : {}),
      ...(o.financial_status === "sale" && tooOld(o) ? { returnable: false as const } : {}),
    }));
}

export function buildMovements(
  raw: RawLiveWindowData,
  packageIds: ReadonlySet<string>,
): ReconciliationInput["movements"] {
  const receiptPackages = new Map<string, { packageId: string; packageCount: number }[]>();
  const seenLines = new Set<string>();
  for (const lot of raw.lots) {
    const line = lot.disposition.line;
    if (seenLines.has(line.id) || !packageIds.has(lot.package_id)) continue;
    seenLines.add(line.id);
    const list = receiptPackages.get(line.receipt_id) ?? [];
    list.push({ packageId: lot.package_id, packageCount: line.received_packages });
    receiptPackages.set(line.receipt_id, list);
  }
  const out: ReconciliationInput["movements"] = [];
  const emittedReceives = new Map<string, string>();
  for (const m of raw.movements) {
    if (m.kind !== "receive") continue;
    const lines = receiptPackages.get(m.receipt_id);
    if (!lines || lines.length !== 1) continue;
    out.push({
      id: m.id, packageId: lines[0].packageId, occurredAt: parseInstant(m.occurred_at),
      kind: "receive", packageCount: lines[0].packageCount,
    });
    emittedReceives.set(m.id, lines[0].packageId);
  }
  for (const m of raw.movements) {
    if (m.kind !== "reverse" || !m.reverses_movement_id) continue;
    const packageId = emittedReceives.get(m.reverses_movement_id);
    if (!packageId) continue;
    out.push({
      id: m.id, packageId, occurredAt: parseInstant(m.occurred_at),
      kind: "reverse", reversesMovementId: m.reverses_movement_id,
    });
  }
  return out;
}

export function buildPhysicalEvents(
  raw: RawLiveWindowData,
  lotMeta: ReturnType<typeof buildLotMeta>,
  packageIds: ReadonlySet<string>,
): ReconciliationInput["events"] {
  const out: ReconciliationInput["events"] = [];
  const validTargets = new Set<string>();
  for (const ev of raw.events) {
    // A write-off is waste of all that was left: it leaves both balances.
    const kind = ev.event_kind === "write_off" ? "waste" : ev.event_kind;
    if ((kind !== "pour" && kind !== "waste") || !ev.bottle_id) continue;
    const meta = lotMeta.get(ev.lot_id);
    if (!meta || !packageIds.has(meta.packageId)) continue;
    const before = remainingSchema.safeParse(ev.before_state);
    const after = remainingSchema.safeParse(ev.after_state);
    if (!before.success || !after.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
    const quantityMl = before.data.remainingMl - after.data.remainingMl;
    if (quantityMl < 1) continue;
    out.push({
      id: ev.id, packageId: meta.packageId, bottleId: ev.bottle_id,
      kind, occurredAt: parseInstant(ev.occurred_at), quantityMl,
      ...(ev.event_kind === "write_off" ? { endedBottle: true as const } : {}),
    });
    validTargets.add(ev.id);
  }
  for (const ev of raw.events) {
    if (ev.event_kind !== "undo" || !ev.bottle_id || !ev.reverses_event_id || !validTargets.has(ev.reverses_event_id)) continue;
    const meta = lotMeta.get(ev.lot_id);
    if (!meta || !packageIds.has(meta.packageId)) continue;
    const before = remainingSchema.safeParse(ev.before_state);
    const after = remainingSchema.safeParse(ev.after_state);
    if (!before.success || !after.success) throw new ReconciliationReadError("reconciliation_read_unavailable");
    const quantityMl = after.data.remainingMl - before.data.remainingMl;
    if (quantityMl < 1) continue;
    out.push({
      id: ev.id, packageId: meta.packageId, bottleId: ev.bottle_id,
      kind: "undo", reversesEventId: ev.reverses_event_id,
      occurredAt: parseInstant(ev.occurred_at), quantityMl,
    });
  }
  return out;
}
