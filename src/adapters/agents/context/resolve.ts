import type { SupabaseClient } from "@supabase/supabase-js";

import {
  buildAgentContext,
  parseAgentHint,
  type AgentContext,
  type AgentConversation,
  type AgentEntity,
} from "@/domains/agents/context";
import { pilotJson, resolvePilotScope } from "@/lib/pilot/scope-context";

import { gatherAgentFacts, type ResolvedPilotScope } from "./facts";
import { lookupVisibleEntity, type EntityLookup } from "./entity-lookup";
import { noteSharedFailure } from "@/lib/observability/shared-failure";

export type AgentConversationScope = { actorUserId: string; actorId: string; businessId: string; venueId: string };

/**
 * Turns the hint's CLAIMED conversation id into a conversation the server
 * vouches for.
 *
 * An implementation MUST NOT vouch for a claimed conversation that does not
 * belong to this signed-in user (`actorUserId`) AND this ledger actor
 * (`actorId`) in this business and venue. Both identities are required because
 * `actors.auth_user_id` can be reassigned: a new account behind the same ledger
 * actor must not resume the old account's conversation. Ids arrive lowercased;
 * return a lowercase id.
 *
 * The turn route checks the claim BEFORE it builds a context
 * (`resolveConversationClaim` in the conversation domain) and answers 409 for a
 * refused claim instead of starting a new conversation, so the caller's turn
 * numbering never points at a conversation it did not start. It then passes a
 * resolver that returns exactly the verified conversation.
 */
export type AgentConversationResolver =
  (claimedId: string | undefined, scope: AgentConversationScope) => Promise<AgentConversation>;

export type ResolveAgentContextOptions = {
  /** Without one, every request starts a new conversation (fail closed). */
  conversation?: AgentConversationResolver;
  entityLookup?: EntityLookup;
  /** Id for a new conversation. Defaults to `crypto.randomUUID`. */
  newConversationId?: () => string;
};

export type AgentContextResolution =
  | { kind: "resolved"; context: AgentContext }
  | { kind: "response"; response: Response };

/**
 * The server side of the assistant's context, for a route handler:
 *
 * 1. `resolvePilotScope` decides the actor and the venue, exactly as every
 *    pilot route does (selection by `businessId` and `venueId` query
 *    parameters, checked against the actor's own grants). Its denials and its
 *    409 "select a venue" answer are returned unchanged; no venue is defaulted.
 * 2. `gatherAgentFacts` reads the covering grant, cost visibility and the
 *    revisions on the same authenticated client.
 * 3. The hint's entity is looked up in this business and venue only.
 * 4. `buildAgentContext` assembles the context.
 *
 * Without a `conversation` resolver it fails closed: every request starts a
 * new conversation at turn 1 and the claimed id is never used.
 */
export async function resolveAgentContext(
  request: Request,
  client: SupabaseClient,
  hint: unknown,
  options: ResolveAgentContextOptions = {},
): Promise<AgentContextResolution> {
  try {
    const scope = await resolvePilotScope(request, client);
    if (scope.kind === "response") return { kind: "response", response: scope.response };
    return await resolveAgentContextForScope(client, scope, hint, options);
  } catch (error) {
    return unavailable(error);
  }
}

function unavailable(error: unknown): AgentContextResolution {
  noteSharedFailure(error);
  console.error("[agents/context] context resolution failed", {
    reason: error instanceof Error ? error.message : "unknown",
  });
  return { kind: "response", response: pilotJson("The assistant is temporarily unavailable.", 503) };
}

/**
 * Steps 2 to 4 of `resolveAgentContext`, for a caller that already resolved
 * the pilot scope on this request and client (the turn route does, through
 * `withProposalScope`). Using that one resolution means the context and the
 * route's own checks speak for the same scope read, not two.
 */
export async function resolveAgentContextForScope(
  client: SupabaseClient,
  scope: ResolvedPilotScope,
  hint: unknown,
  options: ResolveAgentContextOptions = {},
): Promise<AgentContextResolution> {
  try {
    const facts = await gatherAgentFacts(client, scope);
    if (!facts) return { kind: "response", response: pilotJson("Pilot access is not assigned.", 403) };

    const parsed = parseAgentHint(hint);
    const place = { businessId: facts.place.businessId, venueId: facts.place.venueId };
    const lookup = options.entityLookup ?? lookupVisibleEntity;
    const seen: AgentEntity | undefined = parsed.entity
      && await lookup(client, place, parsed.entity).catch(() => false) ? parsed.entity : undefined;

    const conversation = options.conversation
      ? await options.conversation(parsed.conversationId, {
        actorUserId: scope.actorUserId, actorId: scope.actorId, ...place,
      })
      : { id: (options.newConversationId ?? (() => crypto.randomUUID()))(), turn: 1 };

    const context = buildAgentContext({
      facts: { ...facts, conversation },
      hint,
      isEntityVisible: (entity) => seen !== undefined && entity.kind === seen.kind && entity.id === seen.id,
    });
    return { kind: "resolved", context };
  } catch (error) {
    return unavailable(error);
  }
}
