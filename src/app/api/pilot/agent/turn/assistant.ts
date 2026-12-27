import type { SupabaseClient } from "@supabase/supabase-js";

import { resolveAgentContextForScope } from "@/adapters/agents/context";
import { createGuidedDemoModel, GUIDED_DEMO_MODEL_ID } from "@/adapters/agents/demo-model";
import { createAgentReadToolRegistry, createAgentToolPorts } from "@/adapters/agents/tools";
import { readVenueNames } from "@/adapters/agents/tools/venue-names";
import {
  createFailClosedPolicyPort,
  createLivePilotModel,
  LIVE_PILOT_MODEL_ID,
  resolveServerProviderConfig,
  type ProviderPolicyPort,
  type ServerProviderConfig,
} from "@/adapters/llm/pilot-model";
import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import type { AgentContext, AgentConversation, AgentEntity } from "@/domains/agents/context";
import type { StoredTurn } from "@/domains/agents/conversation";
import type { ModelTurnReport, TurnModel } from "@/domains/agents/conversation/ports";
import { ScriptedModel, type ModelPort } from "@/domains/agents/model";
import { acceptedTurns, NameBook, type VenueNames } from "@/domains/agents/question-gate";
import { createReadToolRegistry, type ToolRegistry } from "@/domains/agents/tools";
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
  model: TurnModel;
  tools: ToolRegistry;
  /** A context, or the response to send instead (403 without a catalog grant, 503 on a read fault). */
  buildContext(request: TurnContextRequest): Promise<AgentContext | Response>;
  /**
   * Set in live mode, where the model takes no step until this has accepted the
   * turn's question. It gives the earlier turns the model may be shown, or null
   * for a refused question, and throws when the venue's names can't be read.
   */
  accept?(context: AgentContext, earlier: readonly StoredTurn[], message: string): Promise<StoredTurn[] | null>;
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

/** A model that calls no provider, saying so in the turn's trace. */
function unpriced(model: ModelPort, mode: Exclude<ModelTurnReport["mode"], "live">): TurnModel {
  return Object.assign(model, { report: (): ModelTurnReport => ({ mode, model: null, fallback: null, simpler: false, costCents: 0 }) });
}

export type TurnAssistantOptions = {
  /** Test seam: the model for this request. Defaults to `createOfflineModel()`. */
  model?: TurnModel;
  /** Test seam: the registry for this request. Defaults to the read tools over `client`. */
  tools?: ToolRegistry;
  /** Policy seam for live provider turns; defaults to fail-closed (no outbound calls). */
  policyPort?: ProviderPolicyPort;
  /** HTTP transport seam for live provider turns. */
  fetchImpl?: typeof fetch;
  /** Names seam for live turns; defaults to the venue's own, read as the signed-in person. */
  readNames?: (context: AgentContext) => Promise<VenueNames>;
  /** Server provider config seam for live turns; defaults to `resolveServerProviderConfig()`. */
  providerConfig?: ServerProviderConfig | null;
};

/**
 * The single composition point for one assistant turn, built per request.
 *
 * - Model: the scripted model port by default, `guided-demo` when selected, or
 *   the live provider model with guided-demo fallback when `TERROIR_AGENT_MODEL=live`.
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
function defaultTurnModel(options: TurnAssistantOptions): TurnModel {
  if (process.env.TERROIR_AGENT_MODEL === GUIDED_DEMO_MODEL_ID) {
    return unpriced(createGuidedDemoModel(), "guided");
  }
  if (process.env.TERROIR_AGENT_MODEL === LIVE_PILOT_MODEL_ID) {
    const config = options.providerConfig !== undefined ? options.providerConfig : resolveServerProviderConfig();
    return createLivePilotModel({
      config,
      policyPort: options.policyPort ?? createFailClosedPolicyPort("tenant_consent_unconfigured"),
      fallbackModel: createGuidedDemoModel(),
      fetchImpl: options.fetchImpl,
    });
  }
  return unpriced(createOfflineModel(), "offline");
}

/** Puts the question gate before a live model: the model fails closed until the gate has accepted this turn's question, and answers no other. */
function behindGate(model: TurnModel, readNames: (context: AgentContext) => Promise<VenueNames>): Pick<TurnAssistant, "model" | "accept"> {
  let accepted: string | null = null;
  return {
    model: { ...model, next: async (input, signal) => {
      if (accepted === null || input.messages.findLast(({ role }) => role === "user")?.text !== accepted) throw new Error("question_not_accepted");
      return model.next(input, signal);
    } },
    async accept(context, earlier, message) {
      accepted = null;
      const kept = acceptedTurns(earlier, message, new NameBook(await readNames(context)));
      if (kept !== null) accepted = message;
      return kept;
    },
  };
}

/** The tools and, in live mode, the gated model. They share one set of ports, so the names cost no second stock read. */
function modelAndTools(client: ReceivingDb, options: TurnAssistantOptions): Pick<TurnAssistant, "model" | "tools" | "accept"> {
  const model = options.model ?? defaultTurnModel(options);
  if (process.env.TERROIR_AGENT_MODEL !== LIVE_PILOT_MODEL_ID) return { model, tools: options.tools ?? createAgentReadToolRegistry(client) };
  const ports = createAgentToolPorts(client);
  return { ...behindGate(model, options.readNames ?? ((context) => readVenueNames(ports, context))), tools: options.tools ?? createReadToolRegistry(ports) };
}

export function resolveTurnAssistant(client: SupabaseClient, options: TurnAssistantOptions = {}): TurnAssistant | null {
  return {
    ...modelAndTools(client as unknown as ReceivingDb, options),
    async buildContext({ pilot, conversation, screen }) {
      const verified: AgentConversation = { id: conversation.id, turn: conversation.turn };
      const resolution = await resolveAgentContextForScope(client, pilot, { route: screen.route, entity: screen.entity, conversationId: verified.id }, {
        conversation: async () => ({ ...verified }),
      });
      return resolution.kind === "resolved" ? resolution.context : resolution.response;
    },
  };
}
