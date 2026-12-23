import { createConversationStore } from "@/adapters/agents/conversation-store";
import {
  ADMISSION_REFUSALS, canonicalId, resolveConversationClaim, turnCompletion, turnResultMessage, type BeginResult, type TurnResult,
} from "@/domains/agents/conversation";
import { proposalJson, type ProposalRequestContext } from "@/lib/pilot/agent-proposal-http";
import { pilotJson } from "@/lib/pilot/scope-context";

import { ASSISTANT_UNAVAILABLE, CONVERSATION_UNAVAILABLE, conversationErrorResponse, storedTurnJson } from "../conversations/conversation-http";
import { lookUpProposal } from "./earlier-proposal";
import { stored } from "./store-call";
import type { RecoverRequest } from "./turn-request";

/** Stored and shown when an unfinished turn turns out to have prepared nothing. */
export const TURN_NEVER_FINISHED_TEXT = "This question was never finished, and nothing was prepared. You can ask it again.";
/** Not stored. Beginning the turn again started its wait again, so the server says it is still running until that is over. */
export const NOT_CHECKED_TEXT = "We couldn’t check whether anything was prepared. Wait a couple of minutes, then try again.";

/**
 * Ends a turn whose first attempt was lost, for a browser that no longer has the
 * request: after a refresh only the stored words are left, not the screen they
 * were asked from, so the question can't be sent again as it was. The turn is
 * begun again under the hash it was stored with, so the database decides that its
 * first attempt is old enough to be lost, and only one caller gets to end it. Its
 * outcome is then the proposal that attempt made, or a failure in plain words. While
 * that can't be looked up it stays unfinished. No model is called and nothing is
 * prepared here.
 */
export async function recoverTurn({ client, scope, actorUserId, actorId }: ProposalRequestContext, body: RecoverRequest): Promise<Response> {
  const owner = { userId: canonicalId(actorUserId), actorId: canonicalId(actorId),
    businessId: canonicalId(scope.businessId), venueId: canonicalId(scope.venueId) };
  const conversation = await resolveConversationClaim(owner, { conversationId: body.conversationId, turn: body.turn });
  if (!conversation) return pilotJson(CONVERSATION_UNAVAILABLE, 409);
  const place = { businessId: owner.businessId, venueId: owner.venueId };
  const reply = { scope: place, conversation: { id: conversation.id, turn: conversation.turn } };
  const store = createConversationStore(client);

  let begun: BeginResult;
  let key: { conversationId: string; turn: number; requestHash: string };
  try {
    const turn = await stored(() => store.find(place, conversation.id, conversation.turn));
    if (!turn) return pilotJson(CONVERSATION_UNAVAILABLE, 409);
    key = { conversationId: conversation.id, turn: conversation.turn, requestHash: turn.requestHash };
    begun = await stored(() => store.begin(place, { ...key, startKey: null, personText: turn.personText }));
  } catch (error) {
    return conversationErrorResponse(error);
  }
  if (begun.outcome === "replay") {
    return proposalJson({ ...reply, replay: true, turn: storedTurnJson(begun.stored), message: begun.stored.replyText ?? ASSISTANT_UNAVAILABLE });
  }
  if (begun.outcome !== "admitted") return proposalJson({ code: begun.outcome, message: ADMISSION_REFUSALS[begun.outcome] }, 409);

  const made = await lookUpProposal(client, owner, key);
  if (made === "unknown") {
    // Not ended: it stays unfinished, so the same question to the server can still find out once the lookup works again.
    return pilotJson(NOT_CHECKED_TEXT, 503);
  }
  const result: TurnResult = made ?? { kind: "failed", reason: "timed_out" };
  const message = made ? turnResultMessage(made) : TURN_NEVER_FINISHED_TEXT;
  try {
    await stored(() => store.complete(place, { ...key, ...turnCompletion(result, message) }));
  } catch (error) {
    return conversationErrorResponse(error);
  }
  return proposalJson({ ...reply, result, message });
}
