import type { ProposalView } from "./proposal";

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
