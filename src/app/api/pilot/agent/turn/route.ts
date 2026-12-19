import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import type { ProposalWriter, VenueScope } from "@/domains/agents";
import { canonicalId, runTurn, snapshotTurnContext, turnResultMessage, type TurnContext } from "@/domains/agents/conversation";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

import { resolveTurnAssistant } from "./assistant";
import { turnRequestSchema, type TurnRequest } from "./turn-request";

/** Built only when the turn proposes, on the person's session with a propose-only transport. */
const lazyProposalOnlyWriter: ProposalWriter = {
  propose: async (scope, draft) => (await createProposalOnlyWriter()).propose(scope, draft),
};

type Expected = Readonly<{ scope: Readonly<VenueScope>; actorUserId: string; conversationId: string; turn: number }>;

/** The built context must name exactly the resolved place and person and the requested conversation turn. */
function contextMatches(context: Readonly<TurnContext>, expected: Expected): boolean {
  return context.place.businessId === expected.scope.businessId && context.place.venueId === expected.scope.venueId
    && context.actor.userId === expected.actorUserId
    && context.conversation.id === expected.conversationId && context.conversation.turn === expected.turn;
}

/**
 * One assistant turn for the selected venue. The answer is text or at most one
 * receiving proposal; a person confirms, rejects or undoes it on the existing
 * proposal routes. Nothing here changes stock.
 */
export async function POST(request: Request): Promise<Response> {
  return withProposalScope(request, async ({ client, scope, actorUserId }) => {
    const parsed = turnRequestSchema.safeParse(await readPilotJson(request));
    if (!parsed.success) return pilotJson("Check the message details.", 400);
    const assistant = resolveTurnAssistant();
    if (!assistant) return pilotJson("The assistant is not configured.", 503);
    const body: TurnRequest = parsed.data;
    // Kept apart from anything the builder receives, so the builder cannot move what it is checked against.
    const expected: Expected = Object.freeze({
      scope: Object.freeze({ businessId: canonicalId(scope.businessId), venueId: canonicalId(scope.venueId) }),
      actorUserId: canonicalId(actorUserId), conversationId: body.conversationId, turn: body.turn,
    });
    const built = await assistant.buildContext({
      client, scope: { ...expected.scope }, actorUserId: expected.actorUserId,
      conversation: { id: expected.conversationId, turn: expected.turn }, screen: structuredClone(body.screen),
    });
    const context = snapshotTurnContext(built);
    if (!context || !contextMatches(context, expected)) return pilotJson("The assistant is temporarily unavailable.", 503);
    const result = await runTurn({
      context, message: body.message, history: body.history, model: assistant.model, tools: assistant.tools, writer: lazyProposalOnlyWriter,
    });
    return proposalJson({ scope: expected.scope, result, message: turnResultMessage(result) });
  });
}
