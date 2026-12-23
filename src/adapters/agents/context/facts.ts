import type { SupabaseClient } from "@supabase/supabase-js";

import { AGENT_POLICY, type VerifiedAgentFacts } from "@/domains/agents/context";
import { hashCanonicalPayload } from "@/domains/pilot/receiving/canonical-json";
import { canViewFinancialCost } from "@/lib/pilot/financial-visibility";
import type { PilotScopeResolution } from "@/lib/pilot/scope-context";

import {
  AgentContextSourceError,
  coveringGrants,
  deriveGrantRevision,
  grantCapabilities,
  readCoveringGrants,
  selectGrant,
  type AgentGrantRow,
} from "./grants";

export type ResolvedPilotScope = Extract<PilotScopeResolution, { kind: "resolved" }>;
export type GatheredAgentFacts = Omit<VerifiedAgentFacts, "conversation">;

/**
 * Stand-in for a policy revision, which nothing stores yet: a sha256 of the
 * assistant policy object, so a change to any limit changes the revision.
 */
export const AGENT_POLICY_REVISION = `policy-${hashCanonicalPayload(AGENT_POLICY)}`;

async function isActive(
  client: SupabaseClient, table: string, column: "disabled_at" | "archived_at", id: string,
): Promise<boolean> {
  const { data, error } = await client.from(table).select(`id,${column}`).eq("id", id).limit(1);
  if (error) throw new AgentContextSourceError(`${table}_unavailable`, { cause: error });
  if (!Array.isArray(data)) throw new AgentContextSourceError(`${table}_unreadable`);
  const row = data[0] as Record<string, unknown> | undefined;
  return row !== undefined && row[column] === null;
}

/** The time zone the venue has set (0179), or the policy's fallback while it has set none. Answers name the zone they use. */
async function readTimeZone(client: SupabaseClient, scope: { businessId: string; venueId: string }): Promise<string> {
  const { data, error } = await client.from("pilot_venue_settings").select("time_zone")
    .eq("owner_tenant_id", scope.businessId).eq("venue_id", scope.venueId).limit(1);
  if (error) throw new AgentContextSourceError("pilot_venue_settings_unavailable", { cause: error });
  if (!Array.isArray(data)) throw new AgentContextSourceError("pilot_venue_settings_unreadable");
  const zone = (data[0] as { time_zone?: unknown } | undefined)?.time_zone;
  return typeof zone === "string" ? zone : AGENT_POLICY.timezoneFallback;
}

function financialGrant(grant: AgentGrantRow) {
  return {
    actorId: grant.actor_id, tenantId: grant.tenant_id, tenantKind: grant.tenant_kind,
    scopeKind: grant.scope_kind, venueId: grant.venue_id, canViewCatalog: grant.can_view_catalog,
    viewCost: grant.view_cost, revokedAt: grant.revoked_at,
  };
}

/**
 * Gathers the verified facts for `buildAgentContext` from a scope that
 * `resolvePilotScope` already resolved. Returns `undefined` when the actor no
 * longer holds a catalog grant on the venue (the caller answers 403); throws
 * `AgentContextSourceError` on a read fault (the caller answers 503).
 *
 * - `memberId` is `public.actors.id`, the ledger's actor. There is no member table.
 * - `timezone` is the venue's own, or `AGENT_POLICY.timezoneFallback` while it has set none.
 * - `grantRevision` and `policyRevision` are derived hashes (see their helpers).
 */
export async function gatherAgentFacts(
  client: SupabaseClient, resolved: ResolvedPilotScope,
): Promise<GatheredAgentFacts | undefined> {
  const { businessId, venueId } = resolved.context;
  const scope = { actorId: resolved.actorId, businessId, venueId };
  const [grants, actorActive, tenantActive, venueActive, timezone] = await Promise.all([
    readCoveringGrants(client, scope),
    isActive(client, "actors", "disabled_at", resolved.actorId),
    isActive(client, "tenants", "archived_at", businessId),
    isActive(client, "venues", "archived_at", venueId),
    readTimeZone(client, scope),
  ]);
  const covering = coveringGrants(grants, scope);
  const selected = selectGrant(covering);
  if (!selected || !actorActive || !tenantActive || !venueActive) return undefined;

  // Cost is judged on the selected grant alone: the grant that speaks for the
  // context, so a wider business grant never lends cost to a venue grant.
  const canSeeCost = canViewFinancialCost(
    { actorId: resolved.actorId, tenantId: businessId, venueId,
      actorActive, tenantActive, venueActive, grants: [financialGrant(selected)] },
    { actorId: resolved.actorId, tenantId: businessId, venueId },
  );

  return {
    actor: {
      userId: resolved.actorUserId,
      memberId: resolved.actorId,
      role: selected.role_label,
      capabilities: grantCapabilities(selected),
      grantRevision: deriveGrantRevision(covering),
    },
    place: { businessId, venueId, timezone },
    canSeeCost,
    policyRevision: AGENT_POLICY_REVISION,
  };
}
