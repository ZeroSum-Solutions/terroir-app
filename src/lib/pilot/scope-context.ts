import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";

import { noteFailedRead, readAllPages } from "./scope-context-read";
import { noteSharedFailure } from "@/lib/observability/shared-failure";

/**
 * Business/venue context resolution for the pilot routes.
 *
 * Query parameters never grant authority by themselves: each relation is read
 * as the authenticated user and canonical RLS decides what a grant, a business
 * or a venue is. Every read is paged (`./scope-context-read`) and, with a
 * selection, scoped to the selected business and venue.
 */

export const NO_STORE = {
  "Cache-Control": "no-store",
  Vary: "Cookie",
};

export const PILOT_UUID = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);

export function pilotJson(message: string, status: number): Response {
  return Response.json({ message }, { status, headers: NO_STORE });
}

const grantRowSchema = z.object({
  /**
   * `public.actors.id` — the LEDGER's actor, not the auth user. RLS confines
   * `scope_grants` to `actor_id = scope_internal.current_actor_id()`
   * (0152_scope_foundation.sql:497-499), so every row this query can return
   * already carries the session's own actor row id, and reading it here is the
   * `authenticated`-readable path from `auth.uid()` to `actors.id`.
   */
  actor_id: PILOT_UUID,
  tenant_id: PILOT_UUID,
  tenant_kind: z.enum(["business", "personal"]),
  scope_kind: z.enum(["business_all", "venue", "personal"]),
  venue_id: PILOT_UUID.nullable(),
  role_label: z.enum(["owner", "staff"]),
  can_view_catalog: z.boolean(),
  revoked_at: z.string().nullable(),
});

const businessRowSchema = z.object({ id: PILOT_UUID, name: z.string() });
const venueRowSchema = z.object({
  id: PILOT_UUID,
  business_id: PILOT_UUID,
  name: z.string(),
});

type GrantRow = z.infer<typeof grantRowSchema>;

export type PilotContext = {
  businessId: string;
  businessName: string;
  venueId: string;
  venueName: string;
  role: GrantRow["role_label"];
};

/**
 * The two actor identities the pilot deals in, deliberately not interchangeable.
 *
 * `actorUserId` is `auth.users.id` — what `auth.uid()` returns and what a JWT's
 * `sub` carries. It is an AUTH concern: sessions, sign-in, ownership of the
 * request.
 *
 * `actorId` is `public.actors.id` — the row `scope_internal.current_actor_id()`
 * resolves `auth.uid()` to (0152_scope_foundation.sql:65-70, 376-388). It is a
 * LEDGER concern: `pilot_commit_receipt` binds `actor := current_actor_id()`
 * into position 4 of `jsonb_build_array(1, owner_tenant_id, venue_id, actor_id,
 * normalized)` (0153_stock_ledger.sql:548, 563), so anything that reproduces
 * the ledger's canonical payload must use THIS id. They are different uuids;
 * substituting one for the other silently produces a payload hash the database
 * will never agree with.
 */
export type PilotScopeResolution =
  | { kind: "resolved"; actorUserId: string; actorId: string; context: PilotContext }
  | { kind: "response"; response: Response;
      contextIdentity?: { actorUserId: string; actorId: string };
      contexts?: PilotContext[] };

function authUnavailable(error: { status?: number } | null): boolean {
  return error?.status === 0 || (error?.status ?? 0) >= 500;
}

function requestedContext(request: Request):
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "selected"; businessId: string; venueId: string } {
  const params = new URL(request.url).searchParams;
  const businessIds = params.getAll("businessId");
  const venueIds = params.getAll("venueId");
  if (businessIds.length === 0 && venueIds.length === 0) return { kind: "none" };
  if (businessIds.length !== 1 || venueIds.length !== 1) return { kind: "invalid" };

  const parsed = z.object({ businessId: PILOT_UUID, venueId: PILOT_UUID }).safeParse({
    businessId: businessIds[0],
    venueId: venueIds[0],
  });
  if (!parsed.success) return { kind: "invalid" };
  // PILOT_UUID accepts either case; database ids are lowercase, and the
  // selection is compared and queried as such.
  return {
    kind: "selected",
    businessId: parsed.data.businessId.toLowerCase(),
    venueId: parsed.data.venueId.toLowerCase(),
  };
}

/** A resolvable context together with the actors.id of the grant that carries it. */
type ResolvedContext = { context: PilotContext; actorId: string };

function resolveContexts(
  grants: GrantRow[],
  businesses: z.infer<typeof businessRowSchema>[],
  venues: z.infer<typeof venueRowSchema>[],
): ResolvedContext[] {
  const businessNames = new Map(businesses.map((business) => [business.id, business.name]));
  const contexts = new Map<string, ResolvedContext>();

  for (const venue of venues) {
    const businessName = businessNames.get(venue.business_id);
    if (!businessName) continue;

    const covering = grants.filter((grant) =>
      grant.revoked_at === null
      && grant.tenant_kind === "business"
      && grant.tenant_id === venue.business_id
      && grant.can_view_catalog
      && (grant.scope_kind === "business_all"
        || (grant.scope_kind === "venue" && grant.venue_id === venue.id)));
    const grant = covering.find((candidate) => candidate.scope_kind === "venue")
      ?? covering.find((candidate) => candidate.scope_kind === "business_all");
    if (!grant) continue;

    contexts.set(`${venue.business_id}:${venue.id}`, {
      actorId: grant.actor_id,
      context: {
        businessId: venue.business_id,
        businessName,
        venueId: venue.id,
        venueName: venue.name,
        role: grant.role_label,
      },
    });
  }

  return [...contexts.values()].sort((left, right) =>
    left.context.businessName.localeCompare(right.context.businessName)
    || left.context.venueName.localeCompare(right.context.venueName)
    || left.context.businessId.localeCompare(right.context.businessId)
    || left.context.venueId.localeCompare(right.context.venueId));
}

export async function resolvePilotScope(
  request: Request,
  client: ReceivingDb,
): Promise<PilotScopeResolution> {
  const authenticated = await client.auth.getUser();
  if (authenticated.error || !authenticated.data.user) {
    noteSharedFailure(authenticated.error);
    const unavailable = authUnavailable(authenticated.error);
    return { kind: "response", response: pilotJson(
      unavailable ? "Pilot data is temporarily unavailable." : "Sign in required.",
      unavailable ? 503 : 401,
    ) };
  }

  const selection = requestedContext(request);
  if (selection.kind === "invalid") {
    return { kind: "response", response: pilotJson("Select a valid business and venue.", 400) };
  }

  // A selection scopes every read to its business (and venue), so the answer
  // does not depend on how many other places the member can see. Without one,
  // every page is read before choosing between 403, one context and 409.
  const selected = selection.kind === "selected" ? selection : null;
  // The first page of each read also asks for the exact count (see readAllPages).
  const select = (table: string, columns: string, countRows: boolean) =>
    countRows
      ? client.from(table).select(columns, { count: "exact" })
      : client.from(table).select(columns);
  const [grants, businesses, venues] = await Promise.all([
    readAllPages((from, to, countRows) => {
      let query = select(
        "scope_grants",
        "actor_id,tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,revoked_at",
        countRows,
      ).eq("tenant_kind", "business").eq("can_view_catalog", true).is("revoked_at", null);
      // Both covering kinds (the exact venue and business_all) live under the business.
      if (selected) query = query.eq("tenant_id", selected.businessId);
      return query.order("id").range(from, to);
    }, grantRowSchema),
    readAllPages((from, to, countRows) => {
      let query = select("tenants", "id,name", countRows).eq("kind", "business");
      if (selected) query = query.eq("id", selected.businessId);
      return query.order("id").range(from, to);
    }, businessRowSchema),
    readAllPages((from, to, countRows) => {
      let query = select("venues", "id,name,business_id", countRows);
      if (selected) query = query.eq("id", selected.venueId).eq("business_id", selected.businessId);
      return query.order("id").range(from, to);
    }, venueRowSchema),
  ]);
  if (!grants.ok || !businesses.ok || !venues.ok) {
    noteFailedRead(grants, businesses, venues);
    console.error("[pilot/scope] context resolution failed", {
      grants: grants.ok ? "ok" : grants.reason,
      businesses: businesses.ok ? "ok" : businesses.reason,
      venues: venues.ok ? "ok" : venues.reason,
    });
    return { kind: "response", response: pilotJson("Pilot data is temporarily unavailable.", 503) };
  }

  const contexts = resolveContexts(grants.rows, businesses.rows, venues.rows);
  if (contexts.length === 0) {
    return { kind: "response", response: pilotJson("Pilot access is not assigned.", 403) };
  }

  if (selection.kind === "selected") {
    // Kept although the reads are scoped: the pair must still match exactly.
    const resolved = contexts.find((candidate) =>
      candidate.context.businessId === selection.businessId
      && candidate.context.venueId === selection.venueId);
    if (!resolved) {
      return { kind: "response", response: pilotJson("Pilot access is not assigned.", 403) };
    }
    return {
      kind: "resolved",
      actorUserId: authenticated.data.user.id,
      actorId: resolved.actorId,
      context: resolved.context,
    };
  }
  if (contexts.length > 1) {
    const actorId = contexts[0].actorId;
    if (contexts.some((candidate) => candidate.actorId !== actorId)) {
      noteSharedFailure(null, "SCOPE_AMBIGUOUS");
      return { kind: "response", response: pilotJson("Pilot data is temporarily unavailable.", 503) };
    }
    // Only the context is offered back: actors.id is the ledger's business, not
    // something a client picks a scope with.
    return { kind: "response", contextIdentity: { actorUserId: authenticated.data.user.id, actorId },
      contexts: contexts.map((candidate) => candidate.context), response: Response.json({
      code: "pilot_context_required",
      message: "Select a business and venue.",
      contexts: contexts.map((candidate) => candidate.context),
    }, { status: 409, headers: NO_STORE }) };
  }
  return {
    kind: "resolved",
    actorUserId: authenticated.data.user.id,
    actorId: contexts[0].actorId,
    context: contexts[0].context,
  };
}
