import { z } from "zod";

import { AGENT_ENTITY_KINDS, type AgentEntity } from "./contract";

/**
 * The browser's hint about where the person is. It is UNTRUSTED: it can only
 * name a page, one entity and a conversation it claims to continue. Unknown
 * keys (a venue id, a role, a cost flag) are dropped without effect, and each
 * field is parsed on its own so one bad field does not discard the others.
 */
export type AgentClientHint = {
  route: string;
  entity?: AgentEntity;
  /** Claimed, not verified: the conversation store must confirm ownership. */
  conversationId?: string;
};

/** Where the context says the person is when the hint names no usable page. */
export const UNKNOWN_ROUTE = "/";

const MAX_ROUTE = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const routeSchema = z.string().max(MAX_ROUTE)
  // A same-site path only: one leading slash and plain path characters. No
  // percent escape (so no encoded dot segment), query, fragment, scheme,
  // backslash, whitespace or control character.
  .regex(/^\/(?!\/)[A-Za-z0-9\-._~/[\]]*$/)
  .refine((value) => !value.split("/").some((segment) => segment === ".." || segment === "."));

const uuidSchema = z.string().regex(UUID).transform((value) => value.toLowerCase());

const entitySchema = z.object({
  kind: z.enum(AGENT_ENTITY_KINDS),
  id: uuidSchema,
});

function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return Object.hasOwn(value, key) ? (value as Record<string, unknown>)[key] : undefined;
}

export function parseAgentHint(value: unknown): AgentClientHint {
  const route = routeSchema.safeParse(field(value, "route"));
  const entity = entitySchema.safeParse(field(value, "entity"));
  const conversationId = uuidSchema.safeParse(field(value, "conversationId"));
  return {
    route: route.success ? route.data : UNKNOWN_ROUTE,
    ...(entity.success ? { entity: { kind: entity.data.kind, id: entity.data.id } } : {}),
    ...(conversationId.success ? { conversationId: conversationId.data } : {}),
  };
}
