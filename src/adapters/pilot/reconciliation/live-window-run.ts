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
  type buildLotMeta,
} from "./live-window-assemble";
import { buildConflictUnavailableRow, detectExternalRevisionConflicts } from "./live-window-checks";
import { buildLossMovements } from "./live-window-losses";
import { ReconciliationReadError, type RawLiveWindowData } from "./live-window-schemas";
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

/** This window's events and comps, plus originals outside it that a row inside reverses, is linked to or gives away. */
function rowsForWindow(raw: RawLiveWindowData, opening: bigint, cutoff: bigint) {
  const inside = (value: string) => {
    const at = micros(parseInstant(value));
    return at >= opening && at <= cutoff;
  };
  const events = raw.events.filter((row) => inside(row.occurred_at));
  const sales = new Set(raw.observations.filter((row) => inside(row.occurred_at)).map((row) => row.id));
  const comps = raw.comps.filter((row) => inside(row.recorded_at));
  const referenced = new Set([
    ...comps.map((row) => row.pour_event_id),
    ...events.flatMap((row) => (row.event_kind === "undo" && row.reverses_event_id ? [row.reverses_event_id] : [])),
    ...raw.links.filter((link) => sales.has(link.observation_id)).map((link) => link.physical_event_id),
  ]);
  for (const row of events) referenced.delete(row.id);
  return { comps, events: [...events, ...raw.events.filter((row) => referenced.has(row.id))] };
}

/** Runs reconcile() once for every wine that shares one opening and closing cutoff. */
export function reconcileWindow(
  scope: CustodyScope,
  venue: RawLiveWindowData,
  lotMeta: ReturnType<typeof buildLotMeta>,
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
  const events = buildPhysicalEvents(raw, lotMeta, readyIds);
  const eventIds = new Set(events.map((e) => e.id));
  // Venue-wide observations go through reconcile() before any packageId filter, so conflicting multi-package revisions stay visible.
  const observations = buildObservations(raw.observations, readyIds);
  const observationIds = new Set(observations.map((o) => o.id));
  const links = raw.links
    .filter((l) => observationIds.has(l.observation_id) && eventIds.has(l.physical_event_id))
    .map((l) => ({
      id: l.id, observationId: l.observation_id, physicalEventId: l.physical_event_id, linkedAt: parseInstant(l.linked_at),
    }));
  try {
    // Unmapped POS import rows withhold source_record/occurred_at from authenticated SELECT (0163/0166);
    // unmapped completeness is explicitly surfaced via `unmappedPos.status = "unavailable"`.
    const view = runScopedReconciliation({
      scope, openingAt, cutoff, packages: ready,
      movements: [...buildMovements(raw, readyIds), ...buildLossMovements(raw, events, opening)],
      observations, unmapped: [], events, links,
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
