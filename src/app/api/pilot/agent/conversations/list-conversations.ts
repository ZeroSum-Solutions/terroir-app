import { createConversationStore } from "@/adapters/agents/conversation-store";
import { CHAT_LIST_LIMIT, canonicalId, verifyConversationId, type StoredChat } from "@/domains/agents/conversation";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";

import { conversationErrorResponse } from "./conversation-http";

/**
 * GET /api/pilot/agent/conversations: the caller's newest chats in the
 * selected venue, newest first, each with its first question cut short. Row-
 * level security returns the owner's rows only; each id is also checked
 * against the same owner tuple the turn route derives it from, so a row of
 * another person or venue is dropped whatever the database returned.
 * `startKey` is the key the caller's browser made for that chat: it lets a
 * stopped first question find the chat it started. Nothing is changed here.
 */
export async function listConversations(request: Request): Promise<Response> {
  return withProposalScope(request, async (context) => {
    let stored: StoredChat[];
    try {
      stored = await createConversationStore(context.client).list(context.scope, CHAT_LIST_LIMIT);
    } catch (error) {
      return conversationErrorResponse(error);
    }
    const owner = {
      userId: canonicalId(context.actorUserId), actorId: canonicalId(context.actorId),
      businessId: canonicalId(context.scope.businessId), venueId: canonicalId(context.scope.venueId),
    };
    const owned = await Promise.all(stored.map((chat) => verifyConversationId(owner, chat.id)));
    return proposalJson({
      scope: context.scope,
      conversations: stored.filter((_chat, index) => owned[index]).map(({ id, startKey, createdAt, lastTurn, firstQuestion }) => (
        { id, startKey, createdAt, lastTurn, firstQuestion })),
    });
  });
}
