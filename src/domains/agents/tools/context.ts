import { AGENT_ENTITY_KINDS, agentContextSchema, type AgentContext, type AgentEntityKind } from "../context/contract";

/**
 * The tools read slice 1's canonical `AgentContext` (`../context/contract`).
 * There is no second shape: `ToolContext` is that type, and the schema the
 * registry checks every call against is the canonical schema plus the few
 * rules a read needs on top of it.
 *
 * The canonical schema is strict and lowercases every UUID. The extra rules:
 * the business, venue, user and ledger actor ids must be UUIDs (they reach
 * query filters through `scopeOf`), and `limits.maxRows` must be at least 1.
 */
export const ENTITY_KINDS = AGENT_ENTITY_KINDS;
export type EntityKind = AgentEntityKind;

export const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type ToolContext = AgentContext;

export const toolContextSchema = agentContextSchema.superRefine((context, issues) => {
  const ids = [context.actor.userId, context.actor.memberId, context.place.businessId, context.place.venueId];
  if (!ids.every((value) => UUID_PATTERN.test(value))) issues.addIssue({ code: "custom", message: "scope ids must be UUIDs" });
  if (context.limits.maxRows < 1) issues.addIssue({ code: "custom", message: "maxRows must be at least 1" });
});

/**
 * The one place a tool learns where it may read. Nothing in a tool's input can
 * name a business or venue; every port call is scoped from this.
 *
 * Identity mapping (fixed at integration, see `gatherAgentFacts`):
 * `actor.memberId` is `public.actors.id`, the ledger actor the grants and the
 * bottle-history RPC check, so it becomes `actorId`; `actor.userId` is the
 * signed-in auth user id, so it becomes `actorUserId`.
 */
export type ToolScope = { businessId: string; venueId: string; actorId: string; actorUserId: string };

export function scopeOf(context: ToolContext): ToolScope {
  return {
    businessId: context.place.businessId.toLowerCase(),
    venueId: context.place.venueId.toLowerCase(),
    actorId: context.actor.memberId.toLowerCase(),
    actorUserId: context.actor.userId.toLowerCase(),
  };
}
