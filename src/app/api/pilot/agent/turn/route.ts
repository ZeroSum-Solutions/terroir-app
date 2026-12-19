import { createProposalOnlyWriter } from "@/adapters/agents/proposal-only-client";
import type { ProposalWriter } from "@/domains/agents";
import { runTurn, turnResultMessage, type TurnContext } from "@/domains/agents/conversation";
import { proposalJson, withProposalScope } from "@/lib/pilot/agent-proposal-http";
import { readPilotJson } from "@/lib/pilot/request-body";
import { pilotJson } from "@/lib/pilot/scope-context";

import { resolveTurnAssistant } from "./assistant";
import { turnRequestSchema, type TurnRequest } from "./turn-request";

/** Built only when the turn proposes, on the person's session with a propose-only transport. */
const lazyProposalOnlyWriter: ProposalWriter = {
  propose: async (scope, draft) => (await createProposalOnlyWriter()).propose(scope, draft),
};

function contextMatches(context: TurnContext, scope: { businessId: string; venueId: string }, actorUserId: string, body: TurnRequest): boolean {
  return context.version === 1 && context.place.businessId === scope.businessId && context.place.venueId === scope.venueId
    && context.actor.userId === actorUserId && context.conversation.id === body.conversationId && context.conversation.turn === body.turn;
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
    const body = parsed.data;
    const context = await assistant.buildContext({
      client, scope, actorUserId, conversation: { id: body.conversationId, turn: body.turn }, screen: body.screen,
    });
    if (!contextMatches(context, scope, actorUserId, body)) return pilotJson("The assistant is temporarily unavailable.", 503);
    const result = await runTurn({
      context, message: body.message, history: body.history, model: assistant.model, tools: assistant.tools, writer: lazyProposalOnlyWriter,
    });
    return proposalJson({ scope, result, message: turnResultMessage(result) });
  });
}
