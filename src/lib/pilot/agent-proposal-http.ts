import type { SupabaseClient } from "@supabase/supabase-js";

import { isProposalError, proposalRefusalMessage, type ProposalErrorCode, type VenueScope } from "@/domains/agents";
import { pilotBodyResponse } from "@/lib/pilot/request-body";
import { NO_STORE, pilotJson, resolvePilotScope, type PilotScopeResolution } from "@/lib/pilot/scope-context";
import { createClient } from "@/lib/supabase/server";
import { noteFailure } from "@/lib/observability/note-failure";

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

/** Maps a refusal to its status and a person-facing sentence; faults are 503. */
export function proposalErrorResponse(error: unknown): Response {
  noteFailure(error);
  const body = pilotBodyResponse(error);
  if (body) return body;
  if (isProposalError(error)) {
    return Response.json({ code: error.code, message: proposalRefusalMessage(error.code) ?? "This proposal was refused." },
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
