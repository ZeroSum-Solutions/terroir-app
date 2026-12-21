import type { ReconciliationInput } from "@/domains/pilot/reconciliation/contract";
import {
  runScopedReconciliation,
  type ScopedReconciliationView,
} from "./scoped-reconciliation";

export { runScopedReconciliation };
export type {
  EvidenceCitation,
  EvidenceKind,
  PackageLabelOverride,
  ReconciliationCandidateView,
  ScopedPackageAvailable,
  ScopedPackageReconciliation,
  ScopedPackageUnavailable,
  ScopedReconciliationOptions,
  ScopedReconciliationView,
} from "./scoped-reconciliation";

const demoId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const DEMO_CLOSING_SHIFT_IDS = {
  tenantId: demoId(9001),
  venueId: demoId(9002),
  actorId: demoId(9003),
  packageId: demoId(9101),
  wineId: demoId(9102),
  bottleId: demoId(9103),
  sessionId: demoId(9104),
  countEventId: demoId(9105),
  linkedSaleId: demoId(9201),
  linkedPourId: demoId(9202),
  linkId: demoId(9203),
  unlinkedPourId: demoId(9204),
  voidObservationId: demoId(9205),
  ambiguousRevisionId: demoId(9206),
} as const;

export const DEMO_OPENING_AT = "2026-12-20T16:00:00.000000Z";
export const DEMO_CUTOFF_AT = "2026-12-20T23:30:00.000000Z";

export type DemoClosingShiftWindow = ScopedReconciliationView & {
  input: ReconciliationInput;
};

/**
 * Builds the synthetic closing-shift input pool:
 * - Opening: 2 sealed 750 ml bottles (1,500 ml).
 * - One linked POS sale (150 ml) + physical pour (150 ml) -> counted once.
 * - One unlinked physical pour (150 ml) -> attributed as unmatched_pour.
 * - One POS void (150 ml) -> attributed as void_or_refund.
 * - Closing exact count: 1 sealed bottle + 225 ml open (975 ml), leaving an
 *   unexplained shortage computed live by `reconcile()`.
 */
export function buildDemoClosingShiftInput(): ReconciliationInput {
  const ids = DEMO_CLOSING_SHIFT_IDS;
  return {
    scope: { tenantId: ids.tenantId, venueId: ids.venueId, actorId: ids.actorId },
    openingAt: DEMO_OPENING_AT,
    cutoff: DEMO_CUTOFF_AT,
    packages: [{
      packageId: ids.packageId,
      wineId: ids.wineId,
      vintageYear: 2022,
      packageVolumeMl: 750,
      opening: { sealedPackageCount: 2, openMl: 0 },
      count: {
        sessionId: ids.sessionId,
        countedAt: DEMO_CUTOFF_AT,
        sealedPackageCount: 1,
        openMl: 225,
        eventIds: [ids.countEventId],
      },
    }],
    movements: [],
    observations: [
      {
        id: ids.linkedSaleId,
        packageId: ids.packageId,
        occurredAt: "2026-12-20T18:15:00.000000Z",
        recordedAt: "2026-12-20T18:15:05.000000Z",
        quantityMl: 150,
        financialStatus: "sale",
        sourceSystem: "synthetic_csv_v2",
        sourceEventId: "demo-shift-sale-1",
        sourceRevision: "rev-1",
        sourceRef: "Synthetic closing shift check #104",
        provenance: "synthetic",
        possibleDuplicateOf: null,
      },
      {
        id: ids.voidObservationId,
        packageId: ids.packageId,
        occurredAt: "2026-12-20T20:25:00.000000Z",
        recordedAt: "2026-12-20T20:25:10.000000Z",
        quantityMl: 150,
        financialStatus: "void",
        sourceSystem: "synthetic_csv_v2",
        sourceEventId: "demo-shift-void-2",
        sourceRevision: "rev-1",
        sourceRef: "Synthetic closing shift void #118",
        provenance: "synthetic",
        possibleDuplicateOf: null,
      },
    ],
    unmapped: [],
    events: [
      {
        id: ids.linkedPourId,
        packageId: ids.packageId,
        bottleId: ids.bottleId,
        kind: "pour",
        occurredAt: "2026-12-20T18:14:30.000000Z",
        quantityMl: 150,
      },
      {
        id: ids.unlinkedPourId,
        packageId: ids.packageId,
        bottleId: ids.bottleId,
        kind: "pour",
        occurredAt: "2026-12-20T19:40:00.000000Z",
        quantityMl: 150,
      },
    ],
    links: [{
      id: ids.linkId,
      observationId: ids.linkedSaleId,
      physicalEventId: ids.linkedPourId,
      linkedAt: "2026-12-20T18:16:00.000000Z",
    }],
  };
}

/**
 * Runs the clearly labelled synthetic closing-shift scenario LIVE through
 * `reconcile()`. No reconciliation totals are hardcoded.
 */
export function buildDemoClosingShiftWindow(): DemoClosingShiftWindow {
  const input = buildDemoClosingShiftInput();
  const view = runScopedReconciliation(input, {
    labels: { [DEMO_CLOSING_SHIFT_IDS.packageId]: { wineName: "Synthetic Pinot Noir" } },
    isSyntheticDemo: true,
    scenarioLabel: "Synthetic closing shift (demo)",
    scenarioNotice: "Synthetic closing-shift demo computed live through reconcile(). Not live venue stock.",
  });
  return { ...view, input };
}

/**
 * Builds a synthetic closing-shift window whose POS line has conflicting
 * revisions in-window, causing `reconcile()` to mark the package unavailable.
 */
export function buildIncompleteHistoryDemoWindow(): DemoClosingShiftWindow {
  const input = buildDemoClosingShiftInput();
  input.observations.push({
    ...input.observations[0],
    id: DEMO_CLOSING_SHIFT_IDS.ambiguousRevisionId,
    sourceRevision: "rev-2",
    sourceRef: "Synthetic closing shift check #104 (conflicting revision)",
  });
  const view = runScopedReconciliation(input, {
    labels: { [DEMO_CLOSING_SHIFT_IDS.packageId]: { wineName: "Synthetic Pinot Noir" } },
    isSyntheticDemo: true,
    scenarioLabel: "Synthetic incomplete history (demo)",
    scenarioNotice: "Synthetic ambiguous-revision demo computed live through reconcile().",
  });
  return { ...view, input };
}
