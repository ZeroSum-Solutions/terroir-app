import type { SupabaseClient } from "@supabase/supabase-js";

import type { AgentEntity, AgentEntityKind } from "@/domains/agents/context";

export type EntityPlace = { businessId: string; venueId: string };

/** "May this actor see this entity in THIS venue?" Fails closed. */
export type EntityLookup = (client: SupabaseClient, place: EntityPlace, entity: AgentEntity) => Promise<boolean>;

/**
 * Where each entity kind lives, and the columns that pin it to a business and
 * venue. Row-level security alone is not enough: a person with grants in two
 * venues can read the other venue's rows, so every lookup also filters on the
 * resolved business and venue. Wines and packages have no venue of their own;
 * they count as visible only while approved for this venue.
 *
 * So `screen_describe_entity` only ever receives an approved wine. Its fallback
 * for a wine with no approval and a bottle at a switched-off place ("Wine name
 * unavailable") stays as a guard for an approval withdrawn between this check
 * and the tool's read; it is not reached from the screen otherwise. Letting an
 * unapproved wine through would tell the model it exists here: that is a policy
 * change, made with an `AGENT_POLICY.version` bump, not an adapter edit.
 */
const SOURCES: Record<AgentEntityKind, { table: string; id: string; business: string; venue: string }> = {
  bottle: { table: "physical_bottles", id: "id", business: "owner_tenant_id", venue: "venue_id" },
  count: { table: "pilot_count_sessions", id: "id", business: "owner_tenant_id", venue: "venue_id" },
  delivery: { table: "receipts", id: "id", business: "owner_tenant_id", venue: "venue_id" },
  package: { table: "pilot_v1_approved_catalog", id: "package_id", business: "business_id", venue: "venue_id" },
  wine: { table: "pilot_v1_approved_catalog", id: "wine_id", business: "business_id", venue: "venue_id" },
};

/** The scoped read behind `lookupVisibleEntity`, exposed for the live suite. */
export function queryEntity(client: SupabaseClient, place: EntityPlace, entity: AgentEntity) {
  const source = SOURCES[entity.kind];
  return client.from(source.table).select(source.id)
    .eq(source.id, entity.id.toLowerCase())
    .eq(source.business, place.businessId)
    .eq(source.venue, place.venueId)
    .limit(1);
}

export const lookupVisibleEntity: EntityLookup = async (client, place, entity) => {
  try {
    const { data, error } = await queryEntity(client, place, entity);
    return !error && Array.isArray(data) && data.length === 1;
  } catch {
    return false;
  }
};
