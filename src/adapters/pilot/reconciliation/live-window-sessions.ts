import type { CustodyScope } from "@/domains/custody/contract";
import { micros, type ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import { parseInstant, type PackageCount } from "./live-window-assemble";
import type { CountReconciliationRow, CountSessionRow } from "./live-window-schemas";
import type { CountLines } from "./evidence-index";
import {
  runScopedReconciliation,
  type PackageLabelOverride,
  type ScopedPackageReconciliation,
  type ScopedReconciliationView,
} from "./scoped-reconciliation";

export type UnmappedPosCompleteness = {
  status: "unavailable";
  reason: string;
};

export type LiveReconciliationView = ScopedReconciliationView & {
  posIncluded: boolean;
  windowSource: "count_sessions" | "explicit_params" | "empty";
  unmappedPos?: UnmappedPosCompleteness;
};

export type CommittedSession = {
  sessionId: string;
  operationId: string;
  cutoff: string;
  cutoffMicros: bigint;
};

export const MISSING_OPENING_ONE =
  "Opening count is missing for this package, so expected stock and variance are unavailable.";
export const MISSING_OPENING_UNCHECKED =
  "Opening count is missing for this package, and too much has changed since to check whether its earlier deliveries were used up by then, so expected stock and variance are unavailable.";
export const MISSING_OPENING_ALL =
  "Opening count is missing for every package in the closing count, so expected stock and variance are unavailable.";
export const NO_POS_ACCESS =
  "POS reconciliation access is not assigned, so POS sales, voids, links, and commercial variance are unavailable.";
export const HISTORY_TOO_LONG =
  "The count before this one is too far back, or the venue too busy since then, to read safely, so expected stock and variance are unavailable.";
/** The newest counts were read, but the walk back stopped inside the period the report covers. */
export const REPORT_CUT_SHORT =
  "This period holds more counts or stock changes than can be read safely, so wines counted earlier in it may be missing from this report.";
/** One count of one wine can carry this many lines into the calculation. */
export const MAX_COUNT_LINES = 1_000;
export const TOO_MANY_LINES =
  "This wine has more than 1,000 count lines in one count, too many to compare safely, so expected stock and variance are unavailable.";
export const TOO_MANY_RECORDS =
  "There are more sales or stock changes between these two counts than one comparison can read, so expected stock and variance are unavailable.";
export const SAME_CUTOFF =
  "Two counts of this wine carry the same time, so expected stock and variance are unavailable.";
export const UNDONE_CLOSING =
  "This closing count was undone, so expected stock and variance are unavailable for it.";
export const UNDONE_LIST_FULL =
  "Only the newest 100 counts suggested by the assistant can be checked for an undo, and this venue has that many, so it cannot be confirmed that these counts still stand. Expected stock and variance are unavailable.";

export function unmappedCompleteness(includePos: boolean): UnmappedPosCompleteness {
  return includePos
    ? {
      status: "unavailable",
      reason: "Unmapped POS import rows are not exposed to session-scoped reads (source_record and occurred_at are withheld by column grants), so unmapped POS completeness is unavailable.",
    }
    : {
      status: "unavailable",
      reason: "POS reconciliation access is not assigned, so unmapped POS lines were not queried.",
    };
}

export function unavailableView(
  scope: CustodyScope, openingAt: string, cutoff: string, posIncluded: boolean,
  windowSource: LiveReconciliationView["windowSource"], reason: string,
): LiveReconciliationView {
  return {
    status: "unavailable", isSyntheticDemo: false, posIncluded, windowSource,
    unmappedPos: unmappedCompleteness(posIncluded),
    scope, openingAt, cutoff, inputSha256: null, unavailableReason: reason,
    packages: [], unmappedCount: null, exceptions: [], result: null,
  };
}

export function resolveCommittedSessions(
  sessions: readonly CountSessionRow[],
  reconciliations: readonly CountReconciliationRow[],
): CommittedSession[] {
  const reconBySession = new Map(reconciliations.map((r) => [r.session_id, r]));
  return sessions
    .flatMap((s) => {
      const recon = reconBySession.get(s.id);
      if (!recon) return [];
      const cutoff = parseInstant(s.cutoff);
      return [{ sessionId: s.id, operationId: recon.operation_id, cutoff, cutoffMicros: micros(cutoff) }];
    })
    .sort((a, b) => (a.cutoffMicros < b.cutoffMicros ? -1 : a.cutoffMicros > b.cutoffMicros ? 1 : a.sessionId.localeCompare(b.sessionId)));
}

export function toPackageInput(
  pkg: PackageCount,
  closing: CommittedSession,
  opening?: PackageCount,
): ReconciliationInput["packages"][number] {
  return {
    packageId: pkg.packageId, wineId: pkg.wineId, vintageYear: pkg.vintageYear, packageVolumeMl: pkg.packageVolumeMl,
    opening: opening ? { sealedPackageCount: opening.sealedPackageCount, openMl: opening.openMl } : { sealedPackageCount: 0, openMl: 0 },
    count: {
      sessionId: closing.sessionId, countedAt: closing.cutoff,
      sealedPackageCount: pkg.sealedPackageCount, openMl: pkg.openMl, eventIds: pkg.eventIds,
    },
  };
}

export function buildIncompletePackages(
  scope: CustodyScope, openingAt: string, cutoff: string,
  packages: ReconciliationInput["packages"],
  labels: Record<string, PackageLabelOverride>,
  reason: string,
  countLines?: CountLines,
): ScopedPackageReconciliation[] {
  if (packages.length === 0) return [];
  return runScopedReconciliation(
    { scope, openingAt, cutoff, packages, movements: [], observations: [], unmapped: [], events: [], links: [] },
    { labels, historyIncomplete: true, historyReason: reason, countLines },
  ).packages;
}
