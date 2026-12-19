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
