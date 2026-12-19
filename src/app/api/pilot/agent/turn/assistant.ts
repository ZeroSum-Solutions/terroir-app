import type { SupabaseClient } from "@supabase/supabase-js";

import type { VenueScope } from "@/domains/agents";
import type { TurnContext, TurnModel, TurnTools } from "@/domains/agents/conversation";

/** What the route knows when it asks for a context: resolved server-side, never from the body alone. */
export type TurnContextRequest = {
  client: SupabaseClient;
  scope: VenueScope;
  actorUserId: string;
  conversation: TurnContext["conversation"];
  screen: TurnContext["screen"];
};

/** Everything a turn needs besides the writer, which the route builds itself. */
export type TurnAssistant = {
  model: TurnModel;
  tools: TurnTools;
  buildContext(request: TurnContextRequest): Promise<TurnContext>;
};

/**
 * The single integration point for the conversation turn.
 *
 * INTEGRATION: return the real ModelPort (slice 1), ToolRegistry (slice 2) and
 * server-side context builder (slice 1) here. Until then this returns null and
 * POST /api/pilot/agent/turn answers 503 "assistant not configured". Nothing in
 * this file may read a model key, call a model or open a network connection
 * while it returns null.
 *
 * CONVERSATION OWNERSHIP: the conversation id and turn arrive from the caller.
 * The context builder's conversation resolver MUST reject a conversation that
 * is not this actor's in this venue. A replayed turn keeps its number; the
 * resolver must never adopt, renumber or rewrite the claimed id. The route fails closed if
 * the built context names any other conversation, turn, person or place than
 * the request. Proposal ids are derived from business, venue, person,
 * conversation and turn, so a borrowed conversation id cannot collide with
 * another person's proposals, but ownership is still the resolver's check.
 */
export function resolveTurnAssistant(): TurnAssistant | null {
  return null;
}
