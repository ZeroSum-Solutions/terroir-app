import type { CountProposalView, CountWineIdentity, ProposalView } from "./proposal";

export const BUSINESS = "10000000-0000-0000-0000-000000000001";
export const VENUE = "20000000-0000-0000-0000-000000000001";
export const PROPOSAL = "a0000000-0000-0000-0000-000000000001";
export const OPERATION = "60000000-0000-0000-0000-000000000001";
export const APPROVAL = "30000000-0000-0000-0000-000000000001";
export const PACKAGE = "40000000-0000-0000-0000-000000000001";
export const DIGEST = "a".repeat(64);

/** A synthetic pending receive proposal as `agent_internal.view` builds it. */
export function proposalView(overrides: Partial<ProposalView> = {}): ProposalView {
  const status = overrides.status ?? "pending";
  const undoState = overrides.undoState ?? "not_undone";
  const undoEligible = overrides.undoEligible ?? (status === "executed" && undoState === "not_undone");
  return {
    version: 1, id: PROPOSAL, kind: "receive.commit", scopeKind: "venue", businessId: BUSINESS, venueId: VENUE,
    proposer: "agent", agentRole: "receiving", operationKey: OPERATION, digest: DIGEST, status,
    undoState, undoEligible, canUndo: overrides.canUndo ?? undoEligible,
    failureCode: null, result: null, undoResult: null, createdAt: "2026-12-01T10:00:00Z",
    decidedAt: null, createdByMe: true,
    summary: {
      approvalId: APPROVAL, packageId: PACKAGE, packageCount: "2", sourceRef: "DEL-1", hasCost: false,
      producerName: "Sample Estate", wineName: "Sample Reserve", vintageKind: "year", vintageYear: 2019,
      packageKind: "bottle", volumeMl: 750, venueName: "Synthetic Venue A1",
    },
    events: [{ kind: "proposed", at: "2026-12-01T10:00:00Z" }],
    ...overrides,
  };
}

export function executedResult(kind: "receive" | "reverse" = "receive") {
  return {
    version: 1, operation_id: "70000000-0000-0000-0000-000000000001", operation_key: OPERATION, kind,
    receipt_id: "b1000000-0000-0000-0000-000000000001", reversed_receipt_id: null,
    event_ids: ["e1000000-0000-0000-0000-000000000001"], committed_at: "2026-12-01T10:01:00Z",
  };
}

export const BOTTLE = "50000000-0000-0000-0000-000000000001";
export const LOT = "51000000-0000-0000-0000-000000000001";
export const PLACE = "52000000-0000-0000-0000-000000000001";

/** A synthetic count proposal summary as `agent_internal.count_view(p, false)` builds it. */
export function countProposalSummary(overrides: Record<string, unknown> = {}) {
  return {
    version: 1, id: PROPOSAL, kind: "count.commit", scopeKind: "venue", businessId: BUSINESS, venueId: VENUE,
    proposer: "agent", agentRole: "count_agent", operationKey: OPERATION, digest: DIGEST, status: "pending",
    undoState: "not_undone", undoEligible: false, canUndo: false,
    failureCode: null, result: null, undoResult: null, createdAt: "2026-12-01T10:00:00Z",
    decidedAt: null, createdByMe: true,
    summary: { itemCount: 2, bottleCount: 1, sealedCount: 1, venueName: "Synthetic Venue A1", undoRestoresWithNewBottles: true },
    events: [{ kind: "proposed", at: "2026-12-01T10:00:00Z" }],
    ...overrides,
  };
}

/** The full count view (`pilot_agent_view_proposal`): the summary plus the frozen basis items. */
export function countProposalView(overrides: Record<string, unknown> = {}) {
  return {
    ...countProposalSummary(),
    items: [
      { kind: "bottle", bottleId: BOTTLE, lotId: LOT, wineName: "Sample Reserve", locationLabel: "Synthetic shelf",
        capturedCapacityMl: 750, expectedRemainingMl: 500, countedRemainingMl: 400, stateVersion: 3 },
      { kind: "sealed", lotId: LOT, custodyLocationId: PLACE, wineName: "Sample Reserve", locationLabel: "Synthetic shelf",
        expectedPackages: 4, countedPackages: 3, postingVersion: 2 },
    ],
    ...overrides,
  };
}

export const WINE_IDENTITY: CountWineIdentity = { producerName: "Sample Estate", wineName: "Sample Reserve", vintageKind: "year", vintageYear: 2019, volumeMl: 750 };

/** The full count view as the single read answers it: each item also says which wine its lot is. */
export function countProposalRead(overrides: Record<string, unknown> = {}): CountProposalView {
  const view = countProposalView(overrides) as CountProposalView;
  return { ...view, items: view.items.map((item) => ({ identity: WINE_IDENTITY, ...item })) };
}

export function countResult() {
  return {
    sessionId: "53000000-0000-0000-0000-000000000001", cutoff: "2026-12-01T10:01:00Z",
    beginOperationKey: "54000000-0000-0000-0000-000000000001", commitOperationKey: OPERATION,
  };
}
