import type { CustodyScope } from "@/domains/custody/contract";
import {
  canonicalInstant,
  micros,
  ReconciliationError,
  type ReconciliationInput,
  type VenueException,
} from "@/domains/pilot/reconciliation/contract";
import type { ReceivingDb } from "../receiving-catalog";
import {
  aggregateSessionCounts,
  buildLabels,
  buildLotMeta,
  buildMovements,
  buildObservations,
  buildPhysicalEvents,
  parseInstant,
} from "./live-window-assemble";
import {
  buildConflictUnavailableRow,
  COVERAGE_MISMATCH_MESSAGE,
  detectExternalRevisionConflicts,
  hasComparableCoverage,
  summarizePackageStatus,
} from "./live-window-checks";
import { buildLossMovements } from "./live-window-losses";
import {
  fetchCommittedSessions,
  fetchWindowReconciliationData,
  hasAnyVenueReconciliationRows,
} from "./live-window-read";
import { ReconciliationReadError } from "./live-window-schemas";
import {
  buildIncompletePackages,
  MISSING_OPENING_ALL,
  MISSING_OPENING_ONE,
  resolveCommittedSessions,
  toPackageInput,
  unavailableView,
  unmappedCompleteness,
  type LiveReconciliationView,
  type UnmappedPosCompleteness,
} from "./live-window-sessions";
import {
  runScopedReconciliation,
  type ScopedPackageReconciliation,
  type ScopedReconciliationView,
} from "./scoped-reconciliation";

export { ReconciliationReadError, type ReconciliationReadErrorCode } from "./live-window-schemas";
export type { LiveReconciliationView, UnmappedPosCompleteness };

export type LiveReconciliationParams = {
  packageId?: string;
  openingAt?: string;
  cutoff?: string;
  includePos?: boolean;
};

/**
 * Session-bound, strictly read-only live closing-shift reconciliation reader.
 * Never mutates stock or invokes write RPCs.
 */
export async function readLiveReconciliationWindow(
  client: ReceivingDb,
  scope: CustodyScope,
  params: LiveReconciliationParams = {},
  now: () => Date = () => new Date(),
): Promise<LiveReconciliationView> {
  const includePos = params.includePos ?? true;
  const packageFilter = params.packageId?.toLowerCase();
  const requestedOpening = params.openingAt ? parseInstant(params.openingAt) : undefined;
  const requestedCutoff = params.cutoff ? parseInstant(params.cutoff) : undefined;
  const windowSource: LiveReconciliationView["windowSource"] = requestedOpening || requestedCutoff ? "explicit_params" : "count_sessions";
  const unmappedPos = unmappedCompleteness(includePos);
  const nowIso = canonicalInstant(now().toISOString());

  const { sessions, reconciliations } = await fetchCommittedSessions(client, scope);
  if (sessions.length === 0) {
    if (!(await hasAnyVenueReconciliationRows(client, scope, includePos))) {
      return {
        status: "available", isSyntheticDemo: false, posIncluded: includePos, windowSource: "empty", unmappedPos,
        scope, openingAt: requestedOpening ?? nowIso, cutoff: requestedCutoff ?? nowIso,
        inputSha256: null, packages: [], unmappedCount: 0, exceptions: [], result: null,
      };
    }
    return unavailableView(
      scope, requestedOpening ?? nowIso, requestedCutoff ?? nowIso, includePos, windowSource,
      "No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.",
    );
  }

  const committed = resolveCommittedSessions(sessions, reconciliations);
  if (committed.length === 0) {
    return unavailableView(
      scope, requestedOpening ?? nowIso, requestedCutoff ?? nowIso, includePos, windowSource,
      "No committed closing count session was found for this venue, so closing-shift reconciliation is unavailable.",
    );
  }

  const closing = requestedCutoff
    ? committed.find((s) => s.cutoffMicros === micros(requestedCutoff))
    : committed[committed.length - 1];
  if (!closing) {
    return unavailableView(
      scope, requestedOpening ?? committed[0].cutoff, requestedCutoff ?? nowIso, includePos, windowSource,
      "No committed closing count session matched the requested cutoff, so expected stock and variance are unavailable.",
    );
  }

  const opening = requestedOpening
    ? committed.find((s) => s.cutoffMicros === micros(requestedOpening) && s.cutoffMicros < closing.cutoffMicros)
    : committed.filter((s) => s.cutoffMicros < closing.cutoffMicros).at(-1);

  const raw = await fetchWindowReconciliationData(
    client, scope,
    { openingAt: includePos ? opening?.cutoff : undefined, cutoff: closing.cutoff, closingOperationId: closing.operationId },
    includePos, sessions, reconciliations,
  );
  const lotMeta = buildLotMeta(raw.lots);
  const labels = buildLabels(raw);
  const closingCounts = aggregateSessionCounts(raw.events, closing.operationId, lotMeta);

  if (closingCounts.size === 0 || (packageFilter && !closingCounts.has(packageFilter))) {
    return unavailableView(
      scope, opening?.cutoff ?? requestedOpening ?? closing.cutoff, closing.cutoff, includePos, windowSource,
      packageFilter
        ? "No closing count was found for the requested package in this window."
        : "The closing count session has no counted packages in scope.",
    );
  }

  const openingAt = opening?.cutoff ?? requestedOpening ?? closing.cutoff;
  if (!opening || !includePos) {
    const historyReason = !includePos
      ? "POS reconciliation access is not assigned, so POS sales, voids, links, and commercial variance are unavailable."
      : "No prior opening count session was found before the closing count, so expected stock and variance are unavailable.";
    const selected = packageFilter ? [closingCounts.get(packageFilter)!] : [...closingCounts.values()];
    const incomplete: ReconciliationInput = {
      scope, openingAt, cutoff: closing.cutoff,
      packages: selected.map((pkg) => toPackageInput(pkg, closing)),
      movements: [], observations: [], unmapped: [], events: [], links: [],
    };
    return {
      ...runScopedReconciliation(incomplete, { labels, historyIncomplete: true, historyReason }),
      posIncluded: includePos, windowSource, unmappedPos,
    };
  }

  const openingCounts = aggregateSessionCounts(raw.events, opening.operationId, lotMeta);
  const comparablePackages: ReconciliationInput["packages"] = [];
  const missingOpening: ReconciliationInput["packages"] = [];
  const mismatchedCoverage: ReconciliationInput["packages"] = [];
  for (const pkg of closingCounts.values()) {
    const open = openingCounts.get(pkg.packageId);
    if (!open) missingOpening.push(toPackageInput(pkg, closing));
    else if (!hasComparableCoverage(open, pkg, raw.events, opening.cutoffMicros, closing.cutoffMicros)) {
      mismatchedCoverage.push(toPackageInput(pkg, closing));
    } else comparablePackages.push(toPackageInput(pkg, closing, open));
  }

  const comparableIds = new Set(comparablePackages.map((p) => p.packageId));
  const externalConflicts = detectExternalRevisionConflicts(
    raw.observations, comparableIds, opening.cutoffMicros, closing.cutoffMicros,
  );
  const readyPackages = comparablePackages.filter((p) => !externalConflicts.blocked.has(p.packageId));
  const externalRows = comparablePackages
    .filter((p) => externalConflicts.blocked.has(p.packageId))
    .map((pkg) => buildConflictUnavailableRow(
      pkg, [...externalConflicts.blocked.get(pkg.packageId)!], externalConflicts.citations, labels[pkg.packageId],
    ));

  const readyIds = new Set(readyPackages.map((p) => p.packageId));
  let reconciled: ScopedReconciliationView | null = null;
  if (readyPackages.length > 0) {
    const events = buildPhysicalEvents(raw, lotMeta, readyIds);
    const movements = [...buildMovements(raw, readyIds), ...buildLossMovements(raw, events, opening.cutoffMicros)];
    const eventIds = new Set(events.map((e) => e.id));
    // Run venue-wide observations through reconcile() before any packageId filter so conflicting multi-package revisions stay visible.
    const observations = buildObservations(raw.observations, readyIds);
    const observationIds = new Set(observations.map((o) => o.id));
    const links: ReconciliationInput["links"] = raw.links
      .filter((l) => observationIds.has(l.observation_id) && eventIds.has(l.physical_event_id))
      .map((l) => ({
        id: l.id, observationId: l.observation_id, physicalEventId: l.physical_event_id,
        linkedAt: parseInstant(l.linked_at),
      }));
    try {
      // Unmapped POS import rows withhold source_record/occurred_at from authenticated SELECT (0163/0166);
      // unmapped completeness is explicitly surfaced via `unmappedPos.status = "unavailable"`.
      reconciled = runScopedReconciliation({
        scope, openingAt: opening.cutoff, cutoff: closing.cutoff,
        packages: readyPackages, movements, observations, unmapped: [], events, links,
      }, { labels });
    } catch (error) {
      if (error instanceof ReconciliationError) {
        throw new ReconciliationReadError("reconciliation_read_unavailable", error.code);
      }
      throw error;
    }
  }

  const missingReason = readyPackages.length === 0 && mismatchedCoverage.length === 0 && externalRows.length === 0
    ? MISSING_OPENING_ALL
    : MISSING_OPENING_ONE;
  const allPackages: ScopedPackageReconciliation[] = [
    ...(reconciled?.packages ?? []),
    ...externalRows,
    ...buildIncompletePackages(scope, opening.cutoff, closing.cutoff, missingOpening, labels, missingReason),
    ...buildIncompletePackages(scope, opening.cutoff, closing.cutoff, mismatchedCoverage, labels, COVERAGE_MISMATCH_MESSAGE),
  ].sort((a, b) => a.packageId.localeCompare(b.packageId));

  const allExceptions: VenueException[] = [...(reconciled?.exceptions ?? []), ...externalConflicts.exceptions]
    .sort((a, b) => a.evidenceIds[0].localeCompare(b.evidenceIds[0]));
  const packages = packageFilter ? allPackages.filter((p) => p.packageId === packageFilter) : allPackages;
  const exceptions = packageFilter ? allExceptions.filter((ex) => ex.packageIds.includes(packageFilter)) : allExceptions;
  const summary = summarizePackageStatus(packages, reconciled?.unavailableReason);
  const includeReconciledMeta = Boolean(reconciled && (!packageFilter || readyIds.has(packageFilter)));

  return {
    status: summary.status, isSyntheticDemo: false, posIncluded: includePos, windowSource, unmappedPos,
    scope, openingAt: opening.cutoff, cutoff: closing.cutoff,
    inputSha256: includeReconciledMeta ? reconciled!.inputSha256 : null,
    ...(summary.unavailableReason ? { unavailableReason: summary.unavailableReason } : {}),
    packages, unmappedCount: reconciled?.unmappedCount ?? 0, exceptions,
    result: includeReconciledMeta ? reconciled!.result : null,
  };
}
