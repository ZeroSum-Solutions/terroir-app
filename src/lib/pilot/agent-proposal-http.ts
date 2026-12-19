import type { SupabaseClient } from "@supabase/supabase-js";

import { isProposalError, type ProposalErrorCode, type VenueScope } from "@/domains/agents";
import { pilotBodyResponse } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson, resolvePilotScope, type PilotScopeResolution } from "@/lib/pilot/scope-context";
import { createClient } from "@/lib/supabase/server";

export type ResolvedProposalScope = Extract<PilotScopeResolution, { kind: "resolved" }>;

/**
 * What a proposal route knows after scope resolution. `actorUserId` is the
 * signed-in auth user; `actorId` is the ledger actor (`public.actors.id`) the
 * grants belong to. `pilot` is the whole resolution, for a caller that builds
 * more from the same scope read (the assistant context) instead of reading it
 * again.
 */
export type ProposalRequestContext = {
  client: SupabaseClient;
  scope: VenueScope;
  actorUserId: string;
  actorId: string;
  pilot: ResolvedProposalScope;
};

const STATUS: Partial<Record<ProposalErrorCode, number>> = {
  STOCK_AUTH_REQUIRED: 401,
  STOCK_PERMISSION_DENIED: 403,
  STOCK_COMMAND_INVALID: 400,
  AGENT_PROPOSAL_SCOPE_UNSUPPORTED: 400,
};

const MESSAGE: Partial<Record<ProposalErrorCode, string>> = {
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

/** Maps a refusal to its status and a person-facing sentence; faults are 503. */
export function proposalErrorResponse(error: unknown): Response {
  const body = pilotBodyResponse(error);
  if (body) return body;
  if (isProposalError(error)) {
    return Response.json({ code: error.code, message: MESSAGE[error.code] ?? "This proposal was refused." },
      { status: STATUS[error.code] ?? 409, headers: NO_STORE });
  }
  return pilotJson("Proposals are temporarily unavailable. Retry with the same request.", 503);
}

/** Resolves the caller's venue scope as every pilot route does, then runs. */
export async function withProposalScope(request: Request, run: (context: ProposalRequestContext) => Promise<Response>): Promise<Response> {
  try {
    const client = await createClient() as unknown as SupabaseClient;
    const resolution = await resolvePilotScope(request, client);
    if (resolution.kind === "response") return resolution.response;
    const scope = { businessId: resolution.context.businessId, venueId: resolution.context.venueId };
    return await run({ client, scope, actorUserId: resolution.actorUserId, actorId: resolution.actorId, pilot: resolution });
  } catch (error) {
    return proposalErrorResponse(error);
  }
}

export function proposalJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: NO_STORE });
}
