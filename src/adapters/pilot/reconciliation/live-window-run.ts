import type { CustodyScope } from "@/domains/custody/contract";
import {
  micros,
  ReconciliationError,
  type ReconciliationInput,
  type ReconciliationResult,
  type VenueException,
} from "@/domains/pilot/reconciliation/contract";
import { beforeNextCount } from "@/domains/pilot/reconciliation/deliveries";
import {
  buildCountLines,
  buildMovements,
  buildObservations,
  buildPhysicalEvents,
  instantOf,
  parseInstant,
} from "./live-window-assemble";
import { buildConflictUnavailableRow, detectExternalRevisionConflicts } from "./live-window-checks";
import { buildLossMovements } from "./live-window-losses";
import { returnsFloor, rowsForWindow } from "./live-window-evidence";
import { ReconciliationReadError, type RawLiveWindowData } from "./live-window-schemas";
import { buildIncompletePackages, TOO_MANY_RECORDS } from "./live-window-sessions";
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

type WindowInput = { openingAt: string; cutoff: string; packages: ReconciliationInput["packages"] };

/**
 * Runs reconcile() for the wines that share one opening and closing cutoff: once for all of them,
 * or in halves when that is more than one calculation takes, so a wine is refused only for its own
 * records. The vintages and sizes of one wine stay together, because one can explain another.
 * Earlier sales are read for refunds only, so a wine too full with them is tried without them:
 * such a refund then stays unexplained.
 */
export function reconcileWindow(
  scope: CustodyScope,
  venue: RawLiveWindowData,
  wines: VenueWines,
  labels: Record<string, PackageLabelOverride>,
  window: WindowInput,
): WindowRun[] {
  const opening = micros(window.openingAt);
  const read = micros(venue.returnsFrom);
  const oldest = returnsFloor({ opening, closing: micros(window.cutoff) });
  const whole = runWindow(scope, venue, wines, labels, window, read > oldest ? read : oldest);
  if (whole) return [whole];
  const wineIds = [...new Set(window.packages.map((pkg) => pkg.wineId))].sort();
  if (wineIds.length > 1) {
    const firstHalf = new Set(wineIds.slice(0, Math.ceil(wineIds.length / 2)));
    return [true, false].flatMap((first) => reconcileWindow(scope, venue, wines, labels, {
      ...window, packages: window.packages.filter((pkg) => firstHalf.has(pkg.wineId) === first),
    }));
  }
  return [runWindow(scope, venue, wines, labels, window, opening, true)!];
}

/** The first count of a package after this comparison, or one that was not read and may be it. */
function nextCountOf({ countedAt, firstUnread }: VenueWines, closing: bigint) {
  return (packageId: string) => (countedAt.get(packageId) ?? []).map(({ at }) => at).filter((at) => at > closing)
    .reduce((a, b) => (a === null || b < a ? b : a), firstUnread);
}

/** Null when the rows from `floor` on are more than one calculation takes, and `refuse` does not ask to say so for each wine. */
function runWindow(
  scope: CustodyScope, venue: RawLiveWindowData, wines: VenueWines, labels: Record<string, PackageLabelOverride>,
  window: WindowInput, floor: bigint, refuse = false,
): WindowRun | null {
  const { openingAt, cutoff } = window;
  const opening = micros(openingAt);
  const closing = micros(cutoff);
  const raw = { ...venue, ...rowsForWindow(venue, opening, closing, floor) };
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
  const observations = buildObservations(raw.observations, readyIds, instantOf(floor));
  const observationIds = new Set(observations.map((o) => o.id));
  const links = raw.links
    .filter((l) => observationIds.has(l.observation_id) || eventIds.has(l.physical_event_id))
    .map((l) => ({
      id: l.id, observationId: l.observation_id, physicalEventId: l.physical_event_id, linkedAt: parseInstant(l.linked_at),
    }));
  const movements = [...beforeNextCount(buildMovements(raw, readyIds), nextCountOf(wines, closing)), ...buildLossMovements(raw, events, opening, closing)];
  const countLines = buildCountLines(raw.events);
  if ([events, observations, links, movements].some((rows) => rows.length > MAX_INPUT_ROWS)) {
    return refuse ? {
      packages: [...packages, ...buildIncompletePackages(scope, openingAt, cutoff, ready, labels, TOO_MANY_RECORDS, countLines)],
      exceptions: external.exceptions, result: null,
    } : null;
  }
  try {
    // Unmapped POS import rows withhold source_record/occurred_at from authenticated SELECT (0163/0166);
    // unmapped completeness is explicitly surfaced via `unmappedPos.status = "unavailable"`.
    const view = runScopedReconciliation({
      scope, openingAt, cutoff, packages: ready,
      movements, observations, unmapped: [], events, links,
      unavailableCounts: winesWithUnseenPackages(ready, raw, wines, opening, closing),
    }, { labels, countLines });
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
