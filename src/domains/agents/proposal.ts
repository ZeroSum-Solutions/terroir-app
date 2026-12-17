import { z } from "zod";

/**
 * Agent proposals (migration 0170): an agent proposes a stock command, a
 * person confirms, rejects or undoes it. The database owns identity, digest,
 * replay and every decision; this module only names and validates the shapes
 * that cross the boundary.
 */

export const agentId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const proposalDigest = z.string().regex(/^[0-9a-f]{64}$/);

export const PROPOSAL_KINDS = ["receive.commit", "receive.commit_prepared_cost"] as const;
export const PROPOSAL_STATUSES = ["pending", "executed", "rejected", "failed", "stale"] as const;
export const PROPOSAL_EVENT_KINDS = ["proposed", "executed", "rejected", "failed", "stale", "undone"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

/** Free text a person or role writes: trimmed, no control characters. */
const plainText = (max: number) => z.string().min(1).max(max)
  .refine((value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value), "plain text");

export const sourceRefSchema = plainText(400);
export const reasonSchema = plainText(1000);

const operationResultSchema = z.object({
  operation_id: agentId,
  operation_key: agentId,
  kind: z.enum(["receive", "reverse", "replace"]),
  receipt_id: agentId.nullable(),
  reversed_receipt_id: agentId.nullable(),
  committed_at: z.string(),
}).passthrough();

/** The non-cost view every proposal RPC returns (`agent_internal.view`). */
export const proposalViewSchema = z.strictObject({
  version: z.literal(1),
  id: agentId,
  kind: z.enum(PROPOSAL_KINDS),
  scopeKind: z.enum(["venue", "personal"]),
  businessId: agentId,
  venueId: agentId.nullable(),
  proposer: z.enum(["agent", "person"]),
  agentRole: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  operationKey: agentId,
  digest: proposalDigest,
  status: z.enum(PROPOSAL_STATUSES),
  undoState: z.enum(["not_undone", "undone"]),
  undoEligible: z.boolean(),
  canUndo: z.boolean(),
  failureCode: z.string().nullable(),
  result: operationResultSchema.nullable(),
  undoResult: operationResultSchema.nullable(),
  createdAt: z.string(),
  decidedAt: z.string().nullable(),
  createdByMe: z.boolean(),
  summary: z.strictObject({
    approvalId: agentId.nullable(),
    packageId: agentId.nullable(),
    packageCount: z.string().nullable(),
    sourceRef: z.string().nullable(),
    hasCost: z.boolean(),
    producerName: z.string().nullable(),
    wineName: z.string().nullable(),
    vintageKind: z.string().nullable(),
    vintageYear: z.number().int().nullable(),
    packageKind: z.string().nullable(),
    volumeMl: z.number().int().nullable(),
    venueName: z.string().nullable(),
  }),
  events: z.array(z.strictObject({ kind: z.enum(PROPOSAL_EVENT_KINDS), at: z.string() })),
});
export type ProposalView = z.infer<typeof proposalViewSchema>;

export const proposalListSchema = z.array(proposalViewSchema).max(100);

/** Read only through the cost-gated path: creator with a private cost grant. */
export const proposalCostSchema = z.strictObject({
  version: z.literal(1),
  id: agentId,
  cost: z.unknown().nullable(),
});
export type ProposalCost = z.infer<typeof proposalCostSchema>;

/** Codes the 0170 RPCs raise as their message; anything else is a fault. */
export const PROPOSAL_ERROR_CODES = [
  "STOCK_AUTH_REQUIRED",
  "STOCK_PERMISSION_DENIED",
  "STOCK_COMMAND_INVALID",
  "STOCK_APPROVAL_UNAVAILABLE",
  "STOCK_OPERATION_CONFLICT",
  "STOCK_ALREADY_REVERSED",
  "STOCK_REVERSAL_UNAVAILABLE",
  "STOCK_RECEIPT_UNAVAILABLE",
  "STOCK_LOCATION_UNAVAILABLE",
  "STOCK_ACCOUNT_UNAVAILABLE",
  "AGENT_PROPOSAL_DIGEST_MISMATCH",
  "AGENT_PROPOSAL_CLOSED",
  "AGENT_PROPOSAL_ALREADY_UNDONE",
  "AGENT_PROPOSAL_NOT_EXECUTED",
  "AGENT_PROPOSAL_SCOPE_UNSUPPORTED",
] as const;
export type ProposalErrorCode = (typeof PROPOSAL_ERROR_CODES)[number];

export class ProposalError extends Error {
  constructor(readonly code: ProposalErrorCode, options?: { cause?: unknown }) {
    super(code, options);
    this.name = "ProposalError";
  }
}

export function isProposalError(error: unknown): error is ProposalError {
  return error instanceof ProposalError;
}

const FAILURE_MESSAGES: Partial<Record<ProposalErrorCode, string>> = {
  STOCK_AUTH_REQUIRED: "Sign in required.",
  STOCK_PERMISSION_DENIED: "This action is not assigned to you here.",
  STOCK_COMMAND_INVALID: "Check the proposal details.",
  AGENT_PROPOSAL_SCOPE_UNSUPPORTED: "Proposals need a venue.",
  AGENT_PROPOSAL_DIGEST_MISMATCH: "This proposal changed since you reviewed it. Reload and review it again.",
  AGENT_PROPOSAL_CLOSED: "This proposal is already decided.",
  AGENT_PROPOSAL_ALREADY_UNDONE: "This proposal was already undone.",
  AGENT_PROPOSAL_NOT_EXECUTED: "Only a received proposal can be undone.",
  STOCK_APPROVAL_UNAVAILABLE: "This product is no longer approved for this venue.",
  STOCK_OPERATION_CONFLICT: "This proposal conflicts with stock that was already recorded.",
  STOCK_ALREADY_REVERSED: "This receipt was already reversed.",
  STOCK_RECEIPT_UNAVAILABLE: "The receipt this proposal recorded is no longer available here.",
  STOCK_LOCATION_UNAVAILABLE: "The receiving location for this venue is not available.",
  STOCK_ACCOUNT_UNAVAILABLE: "The stock account for this venue is not available.",
  STOCK_REVERSAL_UNAVAILABLE: "Bottles from this receipt were already used or moved, so it cannot be undone.",
};

/** Plain sentence for a stored or returned proposal refusal code. */
export function proposalFailureMessage(code: string): string {
  return FAILURE_MESSAGES[code as ProposalErrorCode] ?? "Stock refused this proposal.";
}

/** A person's decision. The digest pins the exact proposal they reviewed. */
export const decisionSchema = z.strictObject({ proposalId: agentId, digest: proposalDigest });
export const rejectionSchema = decisionSchema.extend({ reason: reasonSchema });
export const undoSchema = decisionSchema.extend({ undoKey: agentId, reason: reasonSchema });
export type Decision = z.infer<typeof decisionSchema>;
export type Rejection = z.infer<typeof rejectionSchema>;
export type UndoRequest = z.infer<typeof undoSchema>;
