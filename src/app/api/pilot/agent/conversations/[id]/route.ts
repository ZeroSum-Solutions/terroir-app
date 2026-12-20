import { createConversationStore } from "@/adapters/agents/conversation-store";
import { createAnyProposalDesk, createProposalDesk } from "@/adapters/agents/proposal-rpc";
import { agentId } from "@/domains/agents";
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

/**
 * Reload: the caller's conversation in the selected venue, its newest turns
 * oldest first, each with the current status of the proposal it made (a
 * receive or an exact count). Only
 * the owner can read it; anything else is 404 with the same sentence.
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
    const keep = (proposal: { id: string; status: string }) => {
      if (wanted.has(proposal.id) && !statuses.has(proposal.id)) statuses.set(proposal.id, proposal.status);
    };
    if (wanted.size > 0) {
      for (const proposal of await createProposalDesk(context.client).list(context.scope)) keep(proposal);
    }
    // The receiving list holds receives only. A turn's proposal it did not list may be an exact count (0172):
    // read counts by kind on the same session and scope, kept apart so counts never crowd receives out of either list.
    if ([...wanted].some((proposalId) => !statuses.has(proposalId))) {
      const counts = await createAnyProposalDesk(context.client).listByKind(context.scope, [COUNT_PROPOSAL_KIND]);
      for (const proposal of counts.proposals) keep(proposal);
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
