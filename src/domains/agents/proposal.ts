import { z } from "zod";
import { COUNTED_DELIVERY_WORDS, RECEIVE_ONLY_MISSING } from "./counted-delivery-words";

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

const RECEIVING_KIND_SET = new Set<string>(PROPOSAL_KINDS);
const kindOf = (value: unknown): unknown => (value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined);

const isReceivingRow = (row: unknown) => RECEIVING_KIND_SET.has(kindOf(row) as string);

/**
 * The receiving list (`pilot_agent_list_proposals`). A row of a kind this
 * schema does not know (a count, or a kind a later migration adds) is skipped,
 * not a reason to refuse the whole list; a receiving row must still parse
 * strictly. `parseReceivingList` reports how many were skipped.
 */
export const proposalListSchema = z.preprocess(
  (raw) => (Array.isArray(raw) ? raw.filter(isReceivingRow) : raw),
  z.array(proposalViewSchema).max(100),
);

/** The receiving list with the number of rows it skipped. Throws on a malformed receiving row. */
export function parseReceivingList(raw: unknown): { proposals: ProposalView[]; skipped: number } {
  const rows = z.array(z.unknown()).max(100).parse(raw);
  const proposals = proposalListSchema.parse(rows);
  return { proposals, skipped: rows.length - proposals.length };
}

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
  "AGENT_COUNT_ITEM_UNAVAILABLE",
  "AGENT_COUNT_BASIS_CHANGED",
  "AGENT_COUNT_UNDO_UNAVAILABLE",
  "AGENT_COUNT_NOT_EXECUTED",
  "PHYSICAL_COUNT_DELIVERY_REVERSED",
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
  STOCK_COMMAND_INVALID: "Something in this doesn’t fit. Check the details.",
  AGENT_PROPOSAL_SCOPE_UNSUPPORTED: "Choose a venue first.",
  AGENT_PROPOSAL_DIGEST_MISMATCH: "This changed after you looked at it. Reload and check it again.",
  AGENT_PROPOSAL_CLOSED: "This is already closed. Reload to see how it ended.",
  AGENT_PROPOSAL_ALREADY_UNDONE: "This was already undone.",
  AGENT_PROPOSAL_NOT_EXECUTED: "Only a confirmed delivery can be undone.",
  STOCK_APPROVAL_UNAVAILABLE: "This product is no longer approved for this venue.",
  STOCK_OPERATION_CONFLICT: "Something different was already recorded for this, so it wasn’t saved.",
  STOCK_ALREADY_REVERSED: "This receipt was already reversed.",
  STOCK_RECEIPT_UNAVAILABLE: "The delivery this recorded is no longer available here.",
  STOCK_LOCATION_UNAVAILABLE: "The receiving location for this venue is not available.",
  STOCK_ACCOUNT_UNAVAILABLE: "The stock account for this venue is not available.",
  STOCK_REVERSAL_UNAVAILABLE: `Bottles from this receipt may have been used, moved or counted since, so it can’t be undone. ${COUNTED_DELIVERY_WORDS}`,
  AGENT_COUNT_ITEM_UNAVAILABLE: "One of these bottles can’t be counted here now. Look at stock again, then count again.",
  AGENT_COUNT_BASIS_CHANGED: "Stock changed after this count was made, so it wasn’t saved. Count again.",
  AGENT_COUNT_UNDO_UNAVAILABLE: "This stock changed after the count, so the count cannot be undone.",
  PHYSICAL_COUNT_DELIVERY_REVERSED: `A delivery in this count was taken back or replaced, so nothing can be added to it. Other parts of a larger count may have been recorded; reload before planning again. ${RECEIVE_ONLY_MISSING}`,
  AGENT_COUNT_NOT_EXECUTED: "Only a confirmed count can be undone.",
};

/** Message for a code, exported so the HTTP layer shows the same sentence. */
export function proposalRefusalMessage(code: ProposalErrorCode): string | undefined {
  return FAILURE_MESSAGES[code];
}

/** Plain sentence for a stored or returned proposal refusal code. */
export function proposalFailureMessage(code: string): string {
  return FAILURE_MESSAGES[code as ProposalErrorCode] ?? "This couldn’t be saved, so stock didn’t change.";
}

/** A person's decision. The digest pins the exact proposal they reviewed. */
export const decisionSchema = z.strictObject({ proposalId: agentId, digest: proposalDigest });
export const rejectionSchema = decisionSchema.extend({ reason: reasonSchema });
export const undoSchema = decisionSchema.extend({ undoKey: agentId, reason: reasonSchema });
export type Decision = z.infer<typeof decisionSchema>;
export type Rejection = z.infer<typeof rejectionSchema>;
export type UndoRequest = z.infer<typeof undoSchema>;

/* ---------- Exact-count proposals (migration 0172) ---------- */

/** Venue scope only; only the agent proposes; can_count decides, can_view_catalog sees. */
export const COUNT_PROPOSAL_KIND = "count.commit" as const;
export const ALL_PROPOSAL_KINDS = [...PROPOSAL_KINDS, COUNT_PROPOSAL_KIND] as const;
export type AnyProposalKind = (typeof ALL_PROPOSAL_KINDS)[number];

const count = (max: number) => z.number().int().min(0).max(max);
const COUNT_MAX_ML = 999_999_999;
const COUNT_MAX_PACKAGES = 1000;

/** What the agent proposes: the counted quantity per item. The database freezes the basis. */
export const countItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("bottle"), bottleId: agentId, countedRemainingMl: count(COUNT_MAX_ML) }),
  z.strictObject({ kind: z.literal("sealed"), lotId: agentId, custodyLocationId: agentId, countedPackages: count(COUNT_MAX_PACKAGES) }),
]);
export type CountItem = z.infer<typeof countItemSchema>;

const itemKey = (item: CountItem) => (item.kind === "bottle" ? `b:${item.bottleId.toLowerCase()}`
  : `s:${item.lotId.toLowerCase()}/${item.custodyLocationId.toLowerCase()}`);

export const countIntentSchema = z.strictObject({
  kind: z.literal(COUNT_PROPOSAL_KIND),
  proposalId: agentId,
  operationKey: agentId,
  items: z.array(countItemSchema).min(1).max(100)
    .refine((items) => new Set(items.map(itemKey)).size === items.length, "each item once"),
});
export type CountIntent = z.infer<typeof countIntentSchema>;

/** The begin and commit a count (or its compensating undo) ran as. */
const countResultSchema = z.strictObject({
  sessionId: agentId,
  cutoff: z.string(),
  beginOperationKey: agentId,
  commitOperationKey: agentId,
});

/** `agent_internal.count_view(p, false)`: the list row, without the per-item basis. */
export const countProposalSummarySchema = proposalViewSchema.omit({ kind: true, summary: true, result: true, undoResult: true }).extend({
  kind: z.literal(COUNT_PROPOSAL_KIND),
  result: countResultSchema.nullable(),
  undoResult: countResultSchema.nullable(),
  /** Only there when an undo would put stock back on a delivery that was taken back. */
  undoBlock: z.literal("delivery_reversed").optional(),
  summary: z.strictObject({
    itemCount: z.number().int().min(1).max(100),
    bottleCount: z.number().int().min(0).max(100),
    sealedCount: z.number().int().min(0).max(100),
    venueName: z.string().nullable(),
    /** True when an undo would put sealed packages back as NEW bottle rows (the counted-away ones stay retired). */
    undoRestoresWithNewBottles: z.boolean(),
  }),
});
export type CountProposalSummary = z.infer<typeof countProposalSummarySchema>;

/**
 * Which wine a counted lot is, from the receipt that brought it in, which never changes. The database view gives
 * only a wine name, so the single read adds this. It is absent from every other answer and when it could not be read.
 */
export const countWineIdentitySchema = z.strictObject({
  producerName: z.string(), wineName: z.string(), vintageKind: z.enum(["unknown", "non_vintage", "year"]),
  vintageYear: z.number().int().nullable(), volumeMl: z.number().int().min(1),
});
export type CountWineIdentity = z.infer<typeof countWineIdentitySchema>;

/** The frozen basis per item, as the proposal was bound: what was expected and what was counted. */
export const countBasisItemSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("bottle"), bottleId: agentId, lotId: agentId, wineName: z.string().nullable(), locationLabel: z.string().nullable(),
    capturedCapacityMl: count(COUNT_MAX_ML), expectedRemainingMl: count(COUNT_MAX_ML), countedRemainingMl: count(COUNT_MAX_ML),
    stateVersion: z.number().int().min(0), identity: countWineIdentitySchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("sealed"), lotId: agentId, custodyLocationId: agentId, wineName: z.string().nullable(), locationLabel: z.string().nullable(),
    expectedPackages: count(COUNT_MAX_PACKAGES), countedPackages: count(COUNT_MAX_PACKAGES), postingVersion: z.number().int().min(0),
    identity: countWineIdentitySchema.optional(),
  }),
]);

/** `pilot_agent_view_proposal` and every count decision: the summary plus the frozen basis. */
export const countProposalViewSchema = countProposalSummarySchema.extend({ items: z.array(countBasisItemSchema).min(1).max(100) });
export type CountProposalView = z.infer<typeof countProposalViewSchema>;

/** Any proposal a decision or the single view returns, told apart by kind. */
export const anyProposalViewSchema = z.union([proposalViewSchema, countProposalViewSchema]);
export type AnyProposalView = z.infer<typeof anyProposalViewSchema>;
export type AnyProposalSummary = ProposalView | CountProposalSummary;

const LIST_ROW: Record<AnyProposalKind, z.ZodType<AnyProposalSummary>> = {
  "receive.commit": proposalViewSchema,
  "receive.commit_prepared_cost": proposalViewSchema,
  "count.commit": countProposalSummarySchema,
};

/**
 * Reads a list by kind (`pilot_agent_list_proposals_by_kind`): keeps the rows
 * of the asked kinds, each parsed strictly, and counts the rest as skipped.
 * Throws on a malformed row of an asked kind.
 */
export function parseProposalList(raw: unknown, kinds: readonly AnyProposalKind[]): { proposals: AnyProposalSummary[]; skipped: number } {
  const rows = z.array(z.unknown()).max(100).parse(raw);
  const asked = new Set<unknown>(kinds);
  const proposals: AnyProposalSummary[] = [];
  for (const row of rows) {
    const kind = kindOf(row);
    if (asked.has(kind)) proposals.push(LIST_ROW[kind as AnyProposalKind].parse(row));
  }
  return { proposals, skipped: rows.length - proposals.length };
}

/** The role name a count proposal is recorded under. */
export const COUNT_ROLE = "count_agent";

type Scope = { businessId: string; venueId: string };

/** The count half of the propose-only writer: one count proposal, nothing else. */
export interface CountProposalWriter {
  proposeCount(scope: Scope, intent: CountIntent, agentRole: string): Promise<CountProposalView>;
}

/** Person reads and decisions over every kind. Never handed to role code. */
export interface AnyProposalDesk {
  listByKind(scope: Scope, kinds: readonly AnyProposalKind[]): Promise<{ proposals: AnyProposalSummary[]; skipped: number }>;
  view(scope: Scope, proposalId: string): Promise<AnyProposalView>;
  confirm(scope: Scope, decision: Decision): Promise<AnyProposalView>;
  reject(scope: Scope, decision: Rejection): Promise<AnyProposalView>;
  undo(scope: Scope, request: UndoRequest): Promise<AnyProposalView>;
}

/** Validates a count intent and proposes it as the count role. Nothing here changes stock. */
export async function proposeCount(writer: CountProposalWriter, scope: Scope, raw: unknown): Promise<CountProposalView> {
  const parsed = countIntentSchema.safeParse(raw);
  if (!parsed.success) throw new ProposalError("STOCK_COMMAND_INVALID", { cause: parsed.error });
  return writer.proposeCount(scope, parsed.data, COUNT_ROLE);
}

/**
 * The count tool's writer port (`CountProposalPort` in ./tools/count-proposal),
 * over the propose-only writer. The item-unavailable refusal becomes a result;
 * every other refusal or fault throws as it does for any proposal.
 */
export function countProposalPort(writer: CountProposalWriter) {
  return {
    async propose(scope: Scope, request: { proposalId: string; operationKey: string; items: CountItem[] }) {
      try {
        const view = await proposeCount(writer, scope, { kind: COUNT_PROPOSAL_KIND, ...request });
        return { ok: true as const, proposal: { proposalId: view.id, status: view.status, itemCount: view.summary.itemCount,
          undoRestoresWithNewBottles: view.summary.undoRestoresWithNewBottles } };
      } catch (error) {
        if (isProposalError(error) && error.code === "AGENT_COUNT_ITEM_UNAVAILABLE") return { ok: false as const, reason: "item_unavailable" as const };
        throw error;
      }
    },
  };
}
