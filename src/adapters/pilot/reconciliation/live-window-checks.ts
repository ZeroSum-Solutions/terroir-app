import { posSourceFamily } from "@/domains/pilot/pos/mapping-source-family";
import {
  micros,
  type ReconciliationInput,
  type VenueException,
} from "@/domains/pilot/reconciliation/contract";
import { shortEvidenceId, type EvidenceCitation } from "./evidence-index";
import { parseInstant } from "./live-window-assemble";
import {
  ReconciliationReadError,
  type PosObservationRow,
} from "./live-window-schemas";
import type {
  PackageLabelOverride,
  ScopedPackageReconciliation,
  ScopedPackageUnavailable,
} from "./scoped-reconciliation";

export const AMBIGUOUS_REVISION_MESSAGE =
  "Conflicting POS source revisions fall in this window, so expected stock and variance are unavailable.";

export type ExternalRevisionConflicts = {
  blocked: Map<string, Set<string>>;
  exceptions: VenueException[];
  citations: Map<string, EvidenceCitation>;
};

function observationCitation(row: PosObservationRow): EvidenceCitation {
  const status = row.financial_status === "sale"
    ? "POS sale"
    : row.financial_status === "void"
      ? "POS void"
      : "POS refund";
  const ref = row.source_ref ? ` (${row.source_ref})` : "";
  return {
    id: row.id,
    kind: "observation",
    label: `${status} · ${row.source_event_id}`,
    occurredAt: parseInstant(row.occurred_at),
    detail: `${row.quantity_ml} ml · rev ${row.source_revision}${ref}`,
  };
}

/**
 * Detects multi-package POS revision conflicts where at least one conflicting revision
 * targets a package outside `readyIds` (e.g., an uncounted package) so it cannot be
 * passed directly into `reconcile()` without triggering `unknown_package`.
 */
export function detectExternalRevisionConflicts(
  observations: readonly PosObservationRow[],
  readyIds: ReadonlySet<string>,
  openingMicros: bigint,
  cutoffMicros: bigint,
): ExternalRevisionConflicts {
  const groups = new Map<string, PosObservationRow[]>();
  for (const row of observations) {
    const key = JSON.stringify([posSourceFamily(row.source_system), row.source_event_id]);
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  const activeReady = new Set(readyIds);
  const emittedGroups = new Set<string>();
  const blocked = new Map<string, Set<string>>();
  const exceptions: VenueException[] = [];
  const citations = new Map<string, EvidenceCitation>();

  for (;;) {
    let changed = false;
    for (const [key, rows] of groups) {
      if (emittedGroups.has(key)) continue;
      const touchesWindow = rows.some((r) => {
        const at = micros(parseInstant(r.occurred_at));
        return at > openingMicros && at <= cutoffMicros;
      });
      if (!touchesWindow) continue;
      const revisions = new Set(rows.map((r) => r.source_revision));
      if (revisions.size !== rows.length) {
        throw new ReconciliationReadError("reconciliation_read_unavailable", "duplicate_revision");
      }
      if (revisions.size === 1) continue;
      const touchesReady = rows.some((r) => activeReady.has(r.package_id));
      const touchesOutside = rows.some((r) => !activeReady.has(r.package_id));
      if (!touchesReady || !touchesOutside) continue;

      emittedGroups.add(key);
      const evidenceIds = rows.map((r) => r.id).sort();
      const packageIds = [...new Set(rows.map((r) => r.package_id))].sort();
      exceptions.push({ reason: "ambiguous_revision", evidenceIds, packageIds });
      for (const row of rows) citations.set(row.id, observationCitation(row));
      for (const pkgId of packageIds) {
        if (!readyIds.has(pkgId)) continue;
        if (activeReady.delete(pkgId)) changed = true;
        const ids = blocked.get(pkgId) ?? new Set<string>();
        for (const id of evidenceIds) ids.add(id);
        blocked.set(pkgId, ids);
      }
    }
    if (!changed) break;
  }
  exceptions.sort((a, b) => a.evidenceIds[0].localeCompare(b.evidenceIds[0]));
  return { blocked, exceptions, citations };
}

function packageLabel(
  pkg: ReconciliationInput["packages"][number],
  override?: PackageLabelOverride,
): string {
  if (override?.label) return override.label;
  const base = override?.wineName ?? `Package ${shortEvidenceId(pkg.packageId)}`;
  const vintage = pkg.vintageYear !== null ? String(pkg.vintageYear) : "NV";
  return `${base} · ${vintage} · ${pkg.packageVolumeMl} ml`;
}

export function buildConflictUnavailableRow(
  pkg: ReconciliationInput["packages"][number],
  evidenceIds: readonly string[],
  citations: ReadonlyMap<string, EvidenceCitation>,
  override?: PackageLabelOverride,
): ScopedPackageUnavailable {
  const sortedIds = [...evidenceIds].sort();
  return {
    status: "unavailable",
    packageId: pkg.packageId,
    wineId: pkg.wineId,
    label: packageLabel(pkg, override),
    vintageYear: pkg.vintageYear,
    packageVolumeMl: pkg.packageVolumeMl,
    expected: null,
    counted: pkg.count.sealedPackageCount * pkg.packageVolumeMl + pkg.count.openMl,
    variance: null,
    attributed: null,
    unexplained: null,
    reason: "ambiguous_revision",
    message: AMBIGUOUS_REVISION_MESSAGE,
    evidenceIds: sortedIds,
    citations: sortedIds.map((id) => citations.get(id) ?? {
      id, kind: "unknown", label: `Evidence ${shortEvidenceId(id)}`, occurredAt: null, detail: "Referenced evidence row",
    }),
    count: pkg.count,
  };
}

export function summarizePackageStatus(
  packages: readonly ScopedPackageReconciliation[],
  fallbackReason?: string,
): { status: "available" | "partial" | "unavailable"; unavailableReason?: string } {
  const unavailableCount = packages.filter((p) => p.status === "unavailable").length;
  if (packages.length > 0 && unavailableCount === packages.length) {
    const first = packages[0];
    const uniqueMessages = new Set(packages.map((p) => (p.status === "unavailable" ? p.message : "")));
    const reason = uniqueMessages.size === 1 && first.status === "unavailable"
      ? first.message
      : fallbackReason ?? "Reconciliation is unavailable because source history in this window is ambiguous or incomplete.";
    return { status: "unavailable", unavailableReason: reason };
  }
  return { status: unavailableCount > 0 ? "partial" : "available" };
}
