import type {
  ToolScope,
  VarianceCitation,
  VariancePackageRow,
  VarianceQuery,
  VarianceReadPort,
  VarianceSnapshot,
} from "@/domains/agents/tools";
import {
  readLiveReconciliationWindow,
  type EvidenceCitation,
  type LiveReconciliationView,
  type ScopedPackageReconciliation,
} from "@/adapters/pilot/reconciliation";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { custodyScope } from "./stock-ports";

function mapCitation(citation: EvidenceCitation): VarianceCitation {
  return {
    id: citation.id,
    kind: citation.kind,
    label: citation.label,
    occurredAt: citation.occurredAt,
    detail: citation.detail,
  };
}

const minute = (instant: string) => `${instant.slice(0, 10)} ${instant.slice(11, 16)} UTC`;

/** The snapshot states one window. A wine compared between other counts says so in its label. */
function labelWithWindow(pkg: ScopedPackageReconciliation, view: LiveReconciliationView): string {
  const own = pkg.window;
  if (!own || (own.cutoff === view.cutoff && (own.openingAt === null || own.openingAt === view.openingAt))) return pkg.label;
  return own.openingAt
    ? `${pkg.label} (counted ${minute(own.openingAt)} to ${minute(own.cutoff)})`
    : `${pkg.label} (counted ${minute(own.cutoff)})`;
}

function mapPackage(
  pkg: ScopedPackageReconciliation,
  view: LiveReconciliationView,
  businessId: string,
  venueId: string,
): VariancePackageRow {
  const citations = pkg.citations.map(mapCitation);
  const label = labelWithWindow(pkg, view);
  if (pkg.status === "unavailable") {
    return {
      status: "unavailable",
      businessId,
      venueId,
      packageId: pkg.packageId,
      wineId: pkg.wineId,
      label,
      vintageYear: pkg.vintageYear,
      packageVolumeMl: pkg.packageVolumeMl,
      countedMl: pkg.counted,
      reason: pkg.reason,
      message: pkg.message,
      citations,
    };
  }
  return {
    status: "available",
    businessId,
    venueId,
    packageId: pkg.packageId,
    wineId: pkg.wineId,
    label,
    vintageYear: pkg.vintageYear,
    packageVolumeMl: pkg.packageVolumeMl,
    openingMl: pkg.openingMl,
    expectedMl: pkg.expected,
    countedMl: pkg.counted,
    varianceMl: pkg.variance,
    attributedMl: pkg.attributed,
    unexplainedMl: pkg.unexplained,
    linkedCount: pkg.linkedCount,
    candidates: pkg.candidates.map((c) => ({
      kind: c.kind,
      label: c.label,
      attributedMl: c.attributedMl,
      evidenceIds: [...c.evidenceIds],
    })),
    citations,
  };
}

function toSnapshot(view: LiveReconciliationView, observedAt: string): VarianceSnapshot {
  const businessId = view.scope.tenantId;
  const venueId = view.scope.venueId;
  return {
    businessId,
    venueId,
    status: view.status,
    posIncluded: view.posIncluded,
    openingAt: view.openingAt,
    cutoff: view.cutoff,
    observedAt,
    ...(view.unavailableReason ? { unavailableReason: view.unavailableReason } : {}),
    packages: view.packages.map((pkg) => mapPackage(pkg, view, businessId, venueId)),
    unmappedCount: view.unmappedPos?.status === "unavailable" ? null : view.unmappedCount,
    ...(view.unmappedPos ? { unmappedPosStatus: view.unmappedPos.status } : {}),
  };
}

/**
 * Session-bound adapter backing the `explain_variance` agent tool.
 * Caches identical scope+query reads within a turn so repeated calls agree on one snapshot.
 */
export function createVarianceReadPort(client: ReceivingDb, now: () => Date): VarianceReadPort {
  const cache = new Map<string, Promise<VarianceSnapshot>>();
  return {
    readVariance(scope: ToolScope, query: VarianceQuery): Promise<VarianceSnapshot> {
      const key = JSON.stringify([
        scope.actorId, scope.businessId, scope.venueId,
        query.packageId ?? null, query.openingAt ?? null, query.cutoff ?? null, query.includePos,
      ]);
      let pending = cache.get(key);
      if (pending === undefined) {
        pending = readLiveReconciliationWindow(client, custodyScope(scope), {
          packageId: query.packageId,
          openingAt: query.openingAt,
          cutoff: query.cutoff,
          includePos: query.includePos,
        }, now).then((view) => toSnapshot(view, now().toISOString()));
        cache.set(key, pending);
      }
      return pending;
    },
  };
}
