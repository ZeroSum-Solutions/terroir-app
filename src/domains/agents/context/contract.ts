import { z } from "zod";

/**
 * The assistant's request context, version 1.
 *
 * The server builds it on every request (`buildAgentContext`). Identity, venue,
 * capabilities, limits and cost visibility come only from server-verified
 * facts; the browser contributes the page it is on and, at most, one entity it
 * is looking at, and that entity survives only if the server says the actor may
 * see it in this venue.
 *
 * Fields stay plain strings on purpose: the read tools and the conversation
 * turn are written against this shape, and a tighter type here would break
 * their fixtures without making anything safer. Each value is still parsed.
 *
 * Canonical ids: every UUID in a context (`actor.userId`, `actor.memberId`,
 * `place.businessId`, `place.venueId`, `screen.entity.id`, `conversation.id`)
 * is LOWERCASE. `buildAgentContext` lowercases them, so code that derives an
 * id, a digest or a cache key from a context can compare them byte for byte.
 */

export const AGENT_CONTEXT_VERSION = 1;

export const AGENT_ENTITY_KINDS = ["bottle", "wine", "package", "delivery", "count"] as const;
export type AgentEntityKind = (typeof AGENT_ENTITY_KINDS)[number];

/**
 * The capability vocabulary: the boolean column names of `public.scope_grants`
 * (0152, 0153, 0154, 0167), verbatim. `actor.capabilities` lists the ones that
 * are true on the single grant that covers the venue.
 */
export const AGENT_CAPABILITIES = [
  "can_view_catalog",
  "view_cost",
  "can_receive",
  "can_correct",
  "enter_cost",
  "can_service",
  "can_count",
  "can_manage_collection",
  "can_reconcile_pos",
  "can_manage_places",
  "can_place_sealed",
] as const;
export type AgentCapability = (typeof AGENT_CAPABILITIES)[number];

/**
 * Capabilities that only mean something for a personal collection, never in a
 * venue. `pilot_commit_collection` refuses any call with a venue
 * (0157_personal_collection.sql, lines 79-80: `p_venue_id is not null` raises
 * PHYSICAL_PERMISSION_DENIED), so a venue context must not advertise them even
 * when a business grant carries the flag.
 */
export const PERSONAL_ONLY_CAPABILITIES: readonly AgentCapability[] = ["can_manage_collection"];

const text = z.string().min(1).max(256);
const count = z.number().int().nonnegative();

export const agentEntitySchema = z.strictObject({
  kind: z.enum(AGENT_ENTITY_KINDS),
  id: text,
});
export type AgentEntity = z.infer<typeof agentEntitySchema>;

export const agentActorSchema = z.strictObject({
  userId: text,
  memberId: text,
  role: text,
  capabilities: z.array(text).max(64),
  grantRevision: text,
});

export const agentPlaceSchema = z.strictObject({
  businessId: text,
  venueId: text,
  timezone: text,
});

export const agentScreenSchema = z.strictObject({
  route: text,
  entity: agentEntitySchema.optional(),
});

export const agentConversationSchema = z.strictObject({
  id: text,
  turn: count,
});

export const agentLimitsSchema = z.strictObject({
  maxToolCalls: count,
  maxRows: count,
  canSeeCost: z.boolean(),
});

export const agentContextSchema = z.strictObject({
  version: z.literal(AGENT_CONTEXT_VERSION),
  actor: agentActorSchema,
  place: agentPlaceSchema,
  screen: agentScreenSchema,
  conversation: agentConversationSchema,
  limits: agentLimitsSchema,
  /**
   * Revision of the rules the context was built under. The server derives it
   * from the hashed policy object (`AGENT_POLICY`). It MUST be bumped by hand
   * (raise `AGENT_POLICY.version`) whenever authorization meaning changes
   * outside that object: a new capability, a changed grant-selection rule, a
   * changed entity-visibility rule or cost rule. Cache keys include it.
   */
  policyRevision: text,
});

export type AgentActor = z.infer<typeof agentActorSchema>;
export type AgentPlace = z.infer<typeof agentPlaceSchema>;
export type AgentScreen = z.infer<typeof agentScreenSchema>;
export type AgentConversation = z.infer<typeof agentConversationSchema>;
export type AgentLimits = z.infer<typeof agentLimitsSchema>;
export type AgentContext = z.infer<typeof agentContextSchema>;
