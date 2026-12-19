import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { AGENT_CAPABILITIES, PERSONAL_ONLY_CAPABILITIES, type AgentCapability } from "@/domains/agents/context";
import { hashCanonicalPayload } from "@/domains/pilot/receiving/canonical-json";

/**
 * The actor's own grants covering one venue, read on the caller's authenticated
 * client. RLS already confines `scope_grants` to the session's actor
 * (0152 `scope_grants_select_self`); the filters here only narrow.
 */

export class AgentContextSourceError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(reason);
    this.name = "AgentContextSourceError";
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

const GRANT_COLUMNS = [
  "id", "actor_id", "tenant_id", "tenant_kind", "scope_kind", "venue_id", "role_label",
  "granted_at", "revoked_at", ...AGENT_CAPABILITIES,
].join(",");

const grantRowSchema = z.object({
  id: z.string(),
  actor_id: z.string(),
  tenant_id: z.string(),
  tenant_kind: z.enum(["business", "personal"]),
  scope_kind: z.enum(["business_all", "venue", "personal"]),
  venue_id: z.string().nullable(),
  role_label: z.string(),
  granted_at: z.string(),
  revoked_at: z.string().nullable(),
  can_view_catalog: z.boolean(),
  view_cost: z.boolean(),
  can_receive: z.boolean(),
  can_correct: z.boolean(),
  enter_cost: z.boolean(),
  can_service: z.boolean(),
  can_count: z.boolean(),
  can_manage_collection: z.boolean(),
  can_reconcile_pos: z.boolean(),
  can_manage_places: z.boolean(),
  can_place_sealed: z.boolean(),
});
export type AgentGrantRow = z.infer<typeof grantRowSchema>;

export type AgentGrantScope = { actorId: string; businessId: string; venueId: string };

const byId = (left: AgentGrantRow, right: AgentGrantRow) => {
  const a = left.id.toLowerCase(), b = right.id.toLowerCase();
  return a < b ? -1 : a > b ? 1 : 0;
};

const same = (left: string | null, right: string | null) =>
  left !== null && right !== null && left.toLowerCase() === right.toLowerCase();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Reads the two grants that can cover this venue, the actor's active venue
 * grant for it and the actor's active business-wide grant, in ONE query.
 *
 * One query means one database snapshot. Two separate reads could each see a
 * different moment: a transaction that adds a restrictive venue grant and
 * widens the business-wide grant could show the old venue state beside the new
 * business state, and the context would claim permissions that never existed
 * together. The partial unique indexes `scope_grants_active_venue_uq` and
 * `scope_grants_active_business_all_uq` (0152) allow at most one row of each
 * kind, so the query asks for three: a third row, a duplicate kind, a row of
 * any other shape, or a response with no data and no error all fail closed.
 */
export async function readCoveringGrants(client: SupabaseClient, scope: AgentGrantScope): Promise<AgentGrantRow[]> {
  // The venue id is interpolated into the filter string, so it must be a UUID.
  if (!UUID.test(scope.venueId)) throw new AgentContextSourceError("scope_grants_bad_venue");
  const venueId = scope.venueId.toLowerCase();
  const { data, error } = await client.from("scope_grants").select(GRANT_COLUMNS)
    .eq("actor_id", scope.actorId).eq("tenant_id", scope.businessId).eq("tenant_kind", "business")
    .is("revoked_at", null)
    .or(`and(scope_kind.eq.venue,venue_id.eq.${venueId}),and(scope_kind.eq.business_all,venue_id.is.null)`)
    .limit(3);
  if (error) throw new AgentContextSourceError("scope_grants_unavailable", { cause: error });
  if (data === null || data === undefined) throw new AgentContextSourceError("scope_grants_missing");
  const parsed = z.array(grantRowSchema).max(2).safeParse(data);
  if (!parsed.success) throw new AgentContextSourceError("scope_grants_unreadable", { cause: parsed.error });
  const rows = parsed.data;
  if (coveringGrants(rows, scope).length !== rows.length) throw new AgentContextSourceError("scope_grants_out_of_scope");
  const kinds = rows.map((row) => row.scope_kind);
  if (new Set(kinds).size !== kinds.length) throw new AgentContextSourceError("scope_grants_duplicate_kind");
  return rows;
}

/** Active business grants of this actor that cover this venue. */
export function coveringGrants(grants: readonly AgentGrantRow[], scope: AgentGrantScope): AgentGrantRow[] {
  return grants.filter((grant) => grant.revoked_at === null
    && grant.tenant_kind === "business"
    && same(grant.actor_id, scope.actorId)
    && same(grant.tenant_id, scope.businessId)
    && ((grant.scope_kind === "business_all" && grant.venue_id === null)
      || (grant.scope_kind === "venue" && same(grant.venue_id, scope.venueId))));
}

/**
 * The ONE grant the context speaks for, chosen exactly as `resolvePilotScope`
 * chooses the role: a catalog grant on the venue first, then a business-wide
 * catalog grant. Capabilities are never pooled across grants, because the
 * ledger requires one grant to carry every capability an action needs.
 */
export function selectGrant(covering: readonly AgentGrantRow[]): AgentGrantRow | undefined {
  // Ordered by id so the choice never depends on the order rows come back in.
  const catalog = covering.filter((grant) => grant.can_view_catalog).sort(byId);
  return catalog.find((grant) => grant.scope_kind === "venue")
    ?? catalog.find((grant) => grant.scope_kind === "business_all");
}

/** The capabilities a VENUE context may advertise for this grant. */
export function grantCapabilities(grant: AgentGrantRow): AgentCapability[] {
  return AGENT_CAPABILITIES.filter((capability) => grant[capability] && !PERSONAL_ONLY_CAPABILITIES.includes(capability));
}

/**
 * Stand-in for a grant revision, which the schema does not store: a sha256
 * over every covering grant's identity, scope, role, grant time and capability
 * flags. Any grant added, revoked or changed for this venue changes it.
 */
export function deriveGrantRevision(covering: readonly AgentGrantRow[]): string {
  const rows = [...covering]
    .sort(byId)
    .map((grant) => ({
      id: grant.id.toLowerCase(),
      scope: grant.scope_kind,
      venue: grant.venue_id?.toLowerCase() ?? null,
      role: grant.role_label,
      granted: grant.granted_at,
      // Every flag, including personal-only ones, so any change is seen.
      capabilities: AGENT_CAPABILITIES.filter((capability) => grant[capability]),
    }));
  return `grants-${hashCanonicalPayload({ version: 1, grants: rows })}`;
}
