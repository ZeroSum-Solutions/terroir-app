import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  COUNT_PROPOSAL_KIND,
  PROPOSAL_ERROR_CODES,
  ProposalError,
  anyProposalViewSchema,
  countProposalViewSchema,
  parseProposalList,
  parseReceivingList,
  proposalCostSchema,
  proposalViewSchema,
  type AnyProposalDesk,
  type AnyProposalKind,
  type CountProposalWriter,
  type ProposalDesk,
  type ProposalErrorCode,
  type ProposalWriter,
} from "@/domains/agents";

/** A transport or projection fault: never a refusal, never shown as a denial. */
export class ProposalAdapterError extends Error {
  /** The database's own code, set only from an answer it gave. A thrown error's code, such as `EPIPE`, is not one. */
  readonly sqlstate: string | null;
  constructor(reason: string, options?: { cause?: unknown; sqlstate?: string | null }) {
    super(reason, options);
    this.name = "ProposalAdapterError";
    this.sqlstate = options?.sqlstate ?? null;
  }
}

type RpcError = { code?: string | null; message?: string | null };
type RpcClient = Pick<SupabaseClient, "rpc">;

const KNOWN = new Set<string>(PROPOSAL_ERROR_CODES);

/**
 * 0170 raises every refusal as `errcode=…, message='<CODE>'`; supabase-js
 * returns that as `{ code: SQLSTATE, message: CODE }`. Retryable SQLSTATEs
 * (40001, 40P01, 55P03) and unknown messages are faults, so a caller retries
 * with the same identity instead of telling a person they were refused.
 */
export function mapProposalError(error: RpcError): Error {
  const message = (error.message ?? "").trim();
  if (KNOWN.has(message)) return new ProposalError(message as ProposalErrorCode, { cause: error });
  return new ProposalAdapterError("proposal_unavailable", { cause: error, sqlstate: error.code });
}

/**
 * Codes PostgreSQL gives only when it has undone the work: a write goes through one function call in one transaction,
 * and each of these ends it. Serialization, deadlock, lock and cancel, a raised refusal, no permission, then bad data
 * and broken constraints. Not a lost connection (08), a shutdown (57P) or 40003, after which it may have been saved.
 */
const UNDONE_SQLSTATES: ReadonlySet<unknown> = new Set([
  "40001", "40P01", "55P03", "57014", "P0001", "42501",
  "22000", "22001", "22003", "22004", "22007", "22008", "22012", "22021", "22023", "22P02", "22P05",
  "23000", "23001", "23502", "23503", "23505", "23514", "23P01",
]);

/**
 * Whether the database itself turned a write down, so nothing was saved. A lost connection, a gateway's
 * error, an unreadable answer or anything else proves nothing: the write may have been saved, or may be yet.
 */
export function wroteNothing(error: unknown): boolean {
  if (error instanceof ProposalError) return true;
  return error instanceof ProposalAdapterError && UNDONE_SQLSTATES.has(error.sqlstate);
}

const rawJson = z.unknown();

async function call<T>(client: RpcClient, fn: string, args: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
  let answer: { data: unknown; error: RpcError | null };
  try {
    answer = await client.rpc(fn, args);
  } catch (cause) {
    throw new ProposalAdapterError("proposal_unavailable", { cause });
  }
  if (answer.error) throw mapProposalError(answer.error);
  const parsed = schema.safeParse(answer.data);
  if (!parsed.success) throw new ProposalAdapterError("proposal_unreadable", { cause: parsed.error });
  return parsed.data;
}

/** The propose-only writer: a receiving draft through `propose`, a count through `proposeCount`. Both reach `pilot_agent_propose` only. */
export function createProposalWriter(client: RpcClient): ProposalWriter & CountProposalWriter {
  return {
    propose: (scope, draft) => call(client, "pilot_agent_propose", {
      p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: draft.id, p_kind: draft.kind,
      p_payload: draft.payload, p_proposer: "agent", p_agent_role: draft.agentRole,
    }, proposalViewSchema),
    proposeCount: (scope, intent, agentRole) => call(client, "pilot_agent_propose", {
      p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: intent.proposalId, p_kind: COUNT_PROPOSAL_KIND,
      p_payload: { operationKey: intent.operationKey, items: intent.items }, p_proposer: "agent", p_agent_role: agentRole,
    }, countProposalViewSchema),
  };
}

const scoped = (scope: { businessId: string; venueId: string }) => ({ p_business_id: scope.businessId, p_venue_id: scope.venueId });

export function createProposalDesk(client: RpcClient): ProposalDesk {
  return {
    list: async (scope) => {
      const raw = await call(client, "pilot_agent_list_proposals", { p_tenant_id: scope.businessId, p_venue_id: scope.venueId }, rawJson);
      try {
        return parseReceivingList(raw).proposals;
      } catch (cause) {
        throw new ProposalAdapterError("proposal_unreadable", { cause });
      }
    },
    confirm: (scope, d) => call(client, "pilot_agent_confirm", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest }, proposalViewSchema),
    reject: (scope, d) => call(client, "pilot_agent_reject", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_reason: d.reason }, proposalViewSchema),
    undo: (scope, d) => call(client, "pilot_agent_undo",
      { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_undo_key: d.undoKey, p_reason: d.reason }, proposalViewSchema),
    readCost: (scope, id) => call(client, "pilot_agent_read_proposal_cost", { ...scoped(scope), p_id: id }, proposalCostSchema),
  };
}

/**
 * Person reads and decisions over every kind (0172). The receiving desk above
 * keeps its receiving-only shapes; this one reads a decision's answer by kind,
 * lists by an explicit kind filter and reads one proposal with its full basis.
 */
export function createAnyProposalDesk(client: RpcClient): AnyProposalDesk {
  return {
    listByKind: async (scope, kinds: readonly AnyProposalKind[]) => {
      const raw = await call(client, "pilot_agent_list_proposals_by_kind",
        { p_tenant_id: scope.businessId, p_venue_id: scope.venueId, p_kinds: [...kinds] }, rawJson);
      try {
        return parseProposalList(raw, kinds);
      } catch (cause) {
        throw new ProposalAdapterError("proposal_unreadable", { cause });
      }
    },
    view: (scope, id) => call(client, "pilot_agent_view_proposal", { ...scoped(scope), p_id: id }, anyProposalViewSchema),
    confirm: (scope, d) => call(client, "pilot_agent_confirm", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest }, anyProposalViewSchema),
    reject: (scope, d) => call(client, "pilot_agent_reject", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_reason: d.reason },
      anyProposalViewSchema),
    undo: (scope, d) => call(client, "pilot_agent_undo",
      { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_undo_key: d.undoKey, p_reason: d.reason }, anyProposalViewSchema),
  };
}
