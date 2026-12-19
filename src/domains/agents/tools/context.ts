import { z } from "zod";

/**
 * A LOCAL structural copy of the shared AgentContext (contract v1).
 *
 * The server builds the canonical object elsewhere; tools only read it. The
 * names match that contract exactly so the server's object fits without a
 * change, and an integration step replaces this file with an import.
 *
 * The schema is deliberately not strict: a newer context may carry extra
 * fields, and tools never read anything outside these names. Extra fields are
 * stripped before a tool sees the context.
 */
export const ENTITY_KINDS = ["bottle", "wine", "package", "delivery", "count"] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];

export const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const uuid = z.string().regex(UUID_PATTERN);
const text = z.string().min(1).max(200);

export const toolContextSchema = z.object({
  version: z.literal(1),
  actor: z.object({
    userId: uuid,
    memberId: uuid,
    role: text,
    capabilities: z.array(text).max(100),
    grantRevision: text,
  }),
  place: z.object({ businessId: uuid, venueId: uuid, timezone: text }),
  screen: z.object({
    route: z.string().max(500),
    entity: z.object({ kind: z.enum(ENTITY_KINDS), id: z.string().min(1).max(200) }).optional(),
  }),
  conversation: z.object({ id: text, turn: z.number().int().min(0) }),
  limits: z.object({
    maxToolCalls: z.number().int().min(0),
    maxRows: z.number().int().min(1),
    canSeeCost: z.boolean(),
  }),
  policyRevision: text,
});

export type ToolContext = {
  version: 1;
  actor: { userId: string; memberId: string; role: string; capabilities: string[]; grantRevision: string };
  place: { businessId: string; venueId: string; timezone: string };
  screen: { route: string; entity?: { kind: EntityKind; id: string } };
  conversation: { id: string; turn: number };
  limits: { maxToolCalls: number; maxRows: number; canSeeCost: boolean };
  policyRevision: string;
};

/**
 * The one place a tool learns where it may read. Nothing in a tool's input can
 * name a business or venue; every port call is scoped from this.
 *
 * Assumption (until the shared context lands): `actor.memberId` is the
 * actor row id the ledger checks grants against, and `actor.userId` is the
 * signed-in auth user id.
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
