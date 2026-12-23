import type { CustodyScope } from "@/domains/custody/contract";
import {
  micros,
  ReconciliationError,
  type ReconciliationInput,
  type ReconciliationResult,
  type VenueException,
} from "@/domains/pilot/reconciliation/contract";
import {
  buildCountLines,
  buildMovements,
  buildObservations,
  buildPhysicalEvents,
  parseInstant,
} from "./live-window-assemble";
import { buildConflictUnavailableRow, detectExternalRevisionConflicts } from "./live-window-checks";
import { buildLossMovements } from "./live-window-losses";
import { rowsForWindow } from "./live-window-evidence";
import { ReconciliationReadError, type RawLiveWindowData } from "./live-window-schemas";
import { winesWithUnseenPackages, type VenueWines } from "./live-window-siblings";
import {
  runScopedReconciliation,
  type PackageLabelOverride,
  type ScopedPackageReconciliation,
} from "./scoped-reconciliation";

export type WindowRun = {
  packages: ScopedPackageReconciliation[];
  exceptions: VenueException[];
  /** Null when no package of this window could be calculated. */
  result: ReconciliationResult | null;
};

/** The most rows of one kind that one calculation takes. More is refused by name, never cut. */
const MAX_INPUT_ROWS = 10_000;

/** Runs reconcile() once for every wine that shares one opening and closing cutoff. */
export function reconcileWindow(
  scope: CustodyScope,
  venue: RawLiveWindowData,
  wines: VenueWines,
  labels: Record<string, PackageLabelOverride>,
  window: { openingAt: string; cutoff: string; packages: ReconciliationInput["packages"] },
): WindowRun {
  const { openingAt, cutoff } = window;
  const opening = micros(openingAt);
  const closing = micros(cutoff);
  const raw = { ...venue, ...rowsForWindow(venue, opening, closing) };
  const external = detectExternalRevisionConflicts(
    raw.observations, new Set(window.packages.map((p) => p.packageId)), opening, closing,
  );
  const ready = window.packages.filter((p) => !external.blocked.has(p.packageId));
  const packages: ScopedPackageReconciliation[] = window.packages
    .filter((p) => external.blocked.has(p.packageId))
    .map((pkg) => buildConflictUnavailableRow(
      pkg, [...external.blocked.get(pkg.packageId)!], external.citations, labels[pkg.packageId],
    ));
  if (ready.length === 0) return { packages, exceptions: external.exceptions, result: null };

  const readyIds = new Set(ready.map((p) => p.packageId));
  const events = buildPhysicalEvents(raw, wines.lotMeta, readyIds);
  const eventIds = new Set(events.map((e) => e.id));
  // Venue-wide observations go through reconcile() before any packageId filter, so conflicting multi-package revisions stay visible.
  const observations = buildObservations(raw.observations, readyIds, raw.returnsFrom);
  const observationIds = new Set(observations.map((o) => o.id));
  const links = raw.links
    .filter((l) => observationIds.has(l.observation_id) || eventIds.has(l.physical_event_id))
    .map((l) => ({
      id: l.id, observationId: l.observation_id, physicalEventId: l.physical_event_id, linkedAt: parseInstant(l.linked_at),
    }));
  const movements = [...buildMovements(raw, readyIds), ...buildLossMovements(raw, events, opening, closing)];
  if ([events, observations, links, movements].some((rows) => rows.length > MAX_INPUT_ROWS)) {
    throw new ReconciliationReadError("reconciliation_limit_exceeded");
  }
  try {
    // Unmapped POS import rows withhold source_record/occurred_at from authenticated SELECT (0163/0166);
    // unmapped completeness is explicitly surfaced via `unmappedPos.status = "unavailable"`.
    const view = runScopedReconciliation({
      scope, openingAt, cutoff, packages: ready,
      movements, observations, unmapped: [], events, links,
      unavailableCounts: winesWithUnseenPackages(ready, wines, opening, closing),
    }, { labels, countLines: buildCountLines(raw.events) });
    return {
      packages: [...packages, ...view.packages],
      exceptions: [...view.exceptions, ...external.exceptions],
      result: view.result,
    };
  } catch (error) {
    if (error instanceof ReconciliationError) {
      throw new ReconciliationReadError("reconciliation_read_unavailable", error.code);
    }
    throw error;
  }
}
