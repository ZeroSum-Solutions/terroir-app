import { ConversationStoreFault } from "@/adapters/agents/conversation-store";
import { isProposalError } from "@/domains/agents";
import { ConversationRefusal, type StoredTurn } from "@/domains/agents/conversation";
import { pilotJson } from "@/lib/pilot/scope-context";
import { noteFailure } from "@/lib/observability/note-failure";

export const CONVERSATION_UNAVAILABLE = "This conversation is not available here. Start a new conversation.";
export const ASSISTANT_UNAVAILABLE = "The assistant is temporarily unavailable.";
export const TURN_CLOSED = "This message was already answered. Reload the conversation.";

/**
 * A conversation-store failure as the person sees it. Refusals are 4xx with a
 * plain sentence; a session or permission refusal from the database is a
 * ProposalError and is rethrown so `withProposalScope` maps it as every
 * proposal route does; anything else is a 503 fault.
 */
export function conversationErrorResponse(error: unknown): Response {
  noteFailure(error);
  if (error instanceof ConversationRefusal) {
    if (error.code === "unavailable") return pilotJson(CONVERSATION_UNAVAILABLE, 409);
    if (error.code === "turn_closed") return pilotJson(TURN_CLOSED, 409);
    return pilotJson("Check the message details.", 400);
  }
  if (isProposalError(error)) throw error;
  if (error instanceof ConversationStoreFault) return pilotJson(ASSISTANT_UNAVAILABLE, 503);
  throw error;
}

/** A stored turn as the routes return it. */
export function storedTurnJson(turn: StoredTurn) {
  return {
    turn: turn.turn, status: turn.status, personText: turn.personText,
    replyText: turn.replyText, resultKind: turn.resultKind, proposalId: turn.proposalId,
  };
}
