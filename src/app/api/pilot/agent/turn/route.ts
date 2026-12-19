import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import type { ProposalWriter, VenueScope } from "@/domains/agents";
import {
  canonicalId, resolveConversationClaim, runTurn, snapshotTurnContext, turnResultMessage, type TurnContext,
} from "@/domains/agents/conversation";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

import { resolveTurnAssistant } from "./assistant";
import { turnRequestSchema, type TurnRequest } from "./turn-request";

/** Built only when the turn proposes, on the person's session with a propose-only transport. */
const lazyProposalOnlyWriter: ProposalWriter = {
  propose: async (scope, draft) => (await createProposalOnlyWriter()).propose(scope, draft),
};

type Expected = Readonly<{
  scope: Readonly<VenueScope>; actorUserId: string; actorId: string; conversationId: string; turn: number;
}>;

/**
 * The built context must name exactly the resolved place, the signed-in user,
 * the ledger actor (`memberId`) and the verified conversation turn.
 */
function contextMatches(context: Readonly<TurnContext>, expected: Expected): boolean {
  return context.place.businessId === expected.scope.businessId && context.place.venueId === expected.scope.venueId
    && context.actor.userId === expected.actorUserId && context.actor.memberId === expected.actorId
    && context.conversation.id === expected.conversationId && context.conversation.turn === expected.turn;
}

/**
 * One assistant turn for the selected venue. The answer is text or at most one
 * receiving proposal; a person confirms, rejects or undoes it on the existing
 * proposal routes. Nothing here changes stock.
 *
 * Conversations are derived, owner-bound and unordered, with no durable
 * issuance: a first turn sends a `startKey` and gets the derived id back in
 * `conversation`; a later turn sends that id, and an id derived for another
 * person, ledger actor, business or venue is refused (409). Turn order is not
 * enforced. The route stays closed behind the proxy until a conversation-state
 * migration lands (see conversation-id.ts).
 */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope, actorUserId, actorId, pilot }) => {
    const parsed = turnRequestSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Check the message details.", 400);
    const assistant = resolveTurnAssistant(client);
    if (!assistant) return pilotJson("The assistant is not configured.", 503);
    const body: TurnRequest = parsed.data;
    const owner = { userId: canonicalId(actorUserId), actorId: canonicalId(actorId),
      businessId: canonicalId(scope.businessId), venueId: canonicalId(scope.venueId) };
    const claim = body.startKey !== undefined ? { startKey: body.startKey, turn: body.turn }
      : { conversationId: body.conversationId!, turn: body.turn };
    const conversation = await resolveConversationClaim(owner, claim);
    if (!conversation) return pilotJson("This conversation is not available here. Start a new conversation.", 409);
    // Kept apart from anything the builder receives, so the builder cannot move what it is checked against.
    const expected: Expected = Object.freeze({
      scope: Object.freeze({ businessId: owner.businessId, venueId: owner.venueId }),
      actorUserId: owner.userId, actorId: owner.actorId, conversationId: conversation.id, turn: conversation.turn,
    });
    const built = await assistant.buildContext({
      pilot: structuredClone(pilot), conversation: { ...conversation }, screen: structuredClone(body.screen),
    });
    if (built instanceof Response) return built;
    const context = snapshotTurnContext(built);
    if (!context || !contextMatches(context, expected)) return pilotJson("The assistant is temporarily unavailable.", 503);
    const result = await runTurn({
      context, message: body.message, history: body.history, model: assistant.model, tools: assistant.tools, writer: lazyProposalOnlyWriter,
    });
    return proposalJson({
      scope: expected.scope, conversation: { id: expected.conversationId, turn: expected.turn }, result, message: turnResultMessage(result),
    });
  });
}
