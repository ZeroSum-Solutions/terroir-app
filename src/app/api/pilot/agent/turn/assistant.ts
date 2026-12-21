import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAgentContextForScope } from "@/adapters/agents/context";
import { createGuidedDemoModel, GUIDED_DEMO_MODEL_ID } from "@/adapters/agents/demo-model";
import { createAgentReadToolRegistry } from "@/adapters/agents/tools";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { AgentContext, AgentConversation, AgentEntity } from "@/domains/agents/context";
import { ScriptedModel, type ModelPort } from "@/domains/agents/model";
import type { ToolRegistry } from "@/domains/agents/tools";
import type { ResolvedProposalScope } from "@/lib/pilot/agent-proposal-http";

/** What the route knows when it asks for a context: resolved server-side, never from the body alone. */
export type TurnContextRequest = {
  /** The route's own scope resolution on this request and client. The context speaks for exactly this read. */
  pilot: ResolvedProposalScope;
  /** Already verified by the route (`resolveConversationClaim`). */
  conversation: AgentConversation;
  screen: { route: string; entity?: AgentEntity };
};

/** Everything a turn needs besides the writer, which the route builds itself, all bound to one client. */
export type TurnAssistant = {
  model: ModelPort;
  tools: ToolRegistry;
  /** A context, or the response to send instead (403 without a catalog grant, 503 on a read fault). */
  buildContext(request: TurnContextRequest): Promise<AgentContext | Response>;
};

/**
 * Said by the default model. No language model is connected: the assistant
 * runs on the scripted fake behind the model port until the owner chooses a
 * provider, a budget and the data terms. The answer is not grounded.
 */
export const OFFLINE_MODEL_TEXT = "The assistant's language model is not connected yet, so I cannot answer this here. "
  + "Nothing was looked up or changed.";

/**
 * The scripted model the route runs on. A new instance per request: a
 * `ScriptedModel` keeps every input it was asked with, so one shared instance
 * would hold every person's context and run out after one step. The request
 * never chooses the script.
 */
export function createOfflineModel(): ModelPort {
  return new ScriptedModel([{ kind: "say", text: OFFLINE_MODEL_TEXT }]);
}

export type TurnAssistantOptions = {
  /** Test seam: the model for this request. Defaults to `createOfflineModel()`. */
  model?: ModelPort;
  /** Test seam: the registry for this request. Defaults to the read tools over `client`. */
  tools?: ToolRegistry;
};

/**
 * The single composition point for one assistant turn, built per request.
 *
 * - Model: the scripted model port (no provider, no key, no network).
 * - Tools: `createAgentReadToolRegistry(client)`, the read tools.
 * - Context: slice 1's resolver (`resolveAgentContextForScope`) over the
 *   route's own scope resolution, with a conversation resolver that returns
 *   the conversation the route already verified.
 *
 * Every read (context facts, entity lookup, tools) and the proposal write run
 * on the person's own authenticated session: `client` here, and the route's
 * propose-only writer, which is a second client on the same cookies. No
 * service-role client exists on this path.
 */
function defaultTurnModel(): ModelPort {
  return process.env.TERROIR_AGENT_MODEL === GUIDED_DEMO_MODEL_ID
    ? createGuidedDemoModel()
    : createOfflineModel();
}

export function resolveTurnAssistant(client: SupabaseClient, options: TurnAssistantOptions = {}): TurnAssistant | null {
  const tools = options.tools ?? createAgentReadToolRegistry(client as unknown as ReceivingDb);
  return {
    model: options.model ?? defaultTurnModel(),
    tools,
    async buildContext({ pilot, conversation, screen }) {
      const verified: AgentConversation = { id: conversation.id, turn: conversation.turn };
      const resolution = await resolveAgentContextForScope(client, pilot, { route: screen.route, entity: screen.entity, conversationId: verified.id }, {
        conversation: async () => ({ ...verified }),
      });
      return resolution.kind === "resolved" ? resolution.context : resolution.response;
    },
  };
}
