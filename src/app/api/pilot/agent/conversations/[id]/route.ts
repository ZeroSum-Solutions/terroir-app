import { createConversationStore } from "@/adapters/agents/conversation-store";
import { ProposalAdapterError, createAnyProposalDesk, createProposalDesk } from "@/adapters/agents/proposal-rpc";
import { agentId, isProposalError } from "@/domains/agents";
import { RELOAD_TURN_LIMIT, canonicalId, verifyConversationId } from "@/domains/agents/conversation";
import { COUNT_PROPOSAL_KIND } from "@/domains/agents/proposal";
import { proposalJson, withProposalScope, type ProposalRequestContext } from "@/lib/pilot/agent-proposal-http";
import { pilotJson } from "@/lib/pilot/scope-context";

import { CONVERSATION_UNAVAILABLE, conversationErrorResponse, storedTurnJson } from "../conversation-http";

type Params = Promise<{ id: string }>;

/**
 * The conversation id from the path, when it is a well-formed id derived for
 * the caller (the same owner tuple the turn route checks); otherwise null.
 */
async function ownedId(params: Params, context: ProposalRequestContext): Promise<string | null> {
  const parsed = agentId.safeParse((await params).id);
  if (!parsed.success) return null;
  const id = canonicalId(parsed.data);
  const owner = {
    userId: canonicalId(context.actorUserId), actorId: canonicalId(context.actorId),
    businessId: canonicalId(context.scope.businessId), venueId: canonicalId(context.scope.venueId),
  };
  return await verifyConversationId(owner, id) ? id : null;
}

/** A proposal row's own scope; the venue is null for a business-wide row. */
type ScopedRow = { id: string; status: string; businessId: string; venueId: string | null };

/**
 * The count statuses for the turns the receiving list did not cover. A failed
 * count read degrades: those turns reload with a null status instead of
 * failing the whole reload, and one line names the error kind (a refusal code
 * or the adapter's reason, never ids or rows). Any other error is a bug and is rethrown.
 */
async function readCounts(context: ProposalRequestContext): Promise<readonly ScopedRow[]> {
  try {
    return (await createAnyProposalDesk(context.client).listByKind(context.scope, [COUNT_PROPOSAL_KIND])).proposals;
  } catch (error) {
    if (isProposalError(error)) return degraded(error.code);
    if (error instanceof ProposalAdapterError) return degraded(error.message);
    throw error;
  }
}

function degraded(reason: string): readonly ScopedRow[] {
  console.error("[pilot/agent/conversations] count read degraded", { reason });
  return [];
}

/**
 * Reload: the caller's conversation in the selected venue, its newest turns
 * oldest first, each with the current status of the proposal it made (a
 * receive or an exact count). Only the owner can read it; anything else is
 * 404 with the same sentence. A proposal row is attached only when its own
 * business and venue are the request's scope, whatever the database returned.
 */
export async function GET(request: Request, { params }: { params: Params }): Promise<Response> {
  return withProposalScope(request, async (context) => {
    const id = await ownedId(params, context);
    if (!id) return pilotJson(CONVERSATION_UNAVAILABLE, 404);
    let stored;
    try {
      stored = await createConversationStore(context.client).read(context.scope, id, RELOAD_TURN_LIMIT);
    } catch (error) {
      return conversationErrorResponse(error);
    }
    if (!stored) return pilotJson(CONVERSATION_UNAVAILABLE, 404);
    const wanted = new Set(stored.turns.flatMap((turn) => (turn.proposalId ? [turn.proposalId] : [])));
    const statuses = new Map<string, string>();
    const businessId = canonicalId(context.scope.businessId);
    const venueId = canonicalId(context.scope.venueId);
    const keep = (proposal: ScopedRow) => {
      if (canonicalId(proposal.businessId) !== businessId) return;
      if (proposal.venueId === null || canonicalId(proposal.venueId) !== venueId) return;
      if (wanted.has(proposal.id) && !statuses.has(proposal.id)) statuses.set(proposal.id, proposal.status);
    };
    if (wanted.size > 0) {
      for (const proposal of await createProposalDesk(context.client).list(context.scope)) keep(proposal);
    }
    // The receiving list holds receives only. A turn's proposal it did not list may be an exact count (0172):
    // read counts by kind on the same session and scope, kept apart so counts never crowd receives out of either list.
    if ([...wanted].some((proposalId) => !statuses.has(proposalId))) {
      for (const proposal of await readCounts(context)) keep(proposal);
    }
    return proposalJson({
      scope: context.scope,
      conversation: { id: stored.id, lastTurn: stored.lastTurn },
      turns: stored.turns.map((turn) => ({
        ...storedTurnJson(turn),
        proposalStatus: turn.proposalId ? statuses.get(turn.proposalId) ?? null : null,
      })),
    });
  });
}

/**
 * Forget: deletes the caller's conversation and its turns. Proposals and stock
 * are untouched; a proposal the conversation made stays on the proposal desk.
 * Repeating it answers `forgotten: false`, so a retried delete is safe.
 */
export async function DELETE(request: Request, { params }: { params: Params }): Promise<Response> {
  return withProposalScope(request, async (context) => {
    const id = await ownedId(params, context);
    if (!id) return pilotJson(CONVERSATION_UNAVAILABLE, 404);
    let forgotten: boolean;
    try {
      forgotten = await createConversationStore(context.client).forget(context.scope, id);
    } catch (error) {
      return conversationErrorResponse(error);
    }
    return proposalJson({ scope: context.scope, conversation: { id }, forgotten });
  });
}
