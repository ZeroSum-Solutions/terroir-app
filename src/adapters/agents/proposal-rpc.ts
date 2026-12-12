import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";

import {
  PROPOSAL_ERROR_CODES,
  ProposalError,
  proposalCostSchema,
  proposalListSchema,
  proposalViewSchema,
  type ProposalDesk,
  type ProposalErrorCode,
  type ProposalWriter,
} from "@/domains/agents";

/** A transport or projection fault: never a refusal, never shown as a denial. */
export class ProposalAdapterError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(reason, options);
    this.name = "ProposalAdapterError";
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
  return new ProposalAdapterError("proposal_unavailable", { cause: error });
}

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

export function createProposalWriter(client: RpcClient): ProposalWriter {
  return {
    propose: (scope, draft) => call(client, "pilot_agent_propose", {
      p_business_id: scope.businessId, p_venue_id: scope.venueId, p_id: draft.id, p_kind: draft.kind,
      p_payload: draft.payload, p_proposer: "agent", p_agent_role: draft.agentRole,
    }, proposalViewSchema),
  };
}

export function createProposalDesk(client: RpcClient): ProposalDesk {
  const scoped = (scope: { businessId: string; venueId: string }) => ({ p_business_id: scope.businessId, p_venue_id: scope.venueId });
  return {
    list: (scope) => call(client, "pilot_agent_list_proposals", { p_tenant_id: scope.businessId, p_venue_id: scope.venueId }, proposalListSchema),
    confirm: (scope, d) => call(client, "pilot_agent_confirm", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest }, proposalViewSchema),
    reject: (scope, d) => call(client, "pilot_agent_reject", { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_reason: d.reason }, proposalViewSchema),
    undo: (scope, d) => call(client, "pilot_agent_undo",
      { ...scoped(scope), p_id: d.proposalId, p_digest: d.digest, p_undo_key: d.undoKey, p_reason: d.reason }, proposalViewSchema),
    readCost: (scope, id) => call(client, "pilot_agent_read_proposal_cost", { ...scoped(scope), p_id: id }, proposalCostSchema),
  };
}
