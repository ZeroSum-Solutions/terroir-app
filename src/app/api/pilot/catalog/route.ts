import { z } from "zod";

import type { ReceivingDb } from "@/adapters/pilot/receiving-catalog";
import { createClient } from "@/lib/supabase/server";
import { noteFailure } from "@/lib/observability/note-failure";

const NO_STORE = {
  "Cache-Control": "no-store",
  Vary: "Cookie",
};

const UUID = z.string().regex(
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
);
// A requested id is compared exactly with the stored ones, so it is compared in lower case.
const REQUESTED_UUID = UUID.transform(value => value.toLowerCase());

const grantRowSchema = z.object({
  tenant_id: UUID,
  tenant_kind: z.enum(["business", "personal"]),
  scope_kind: z.enum(["business_all", "venue", "personal"]),
  venue_id: UUID.nullable(),
  role_label: z.enum(["owner", "staff"]),
  can_view_catalog: z.boolean(),
  revoked_at: z.string().nullable(),
});

const businessRowSchema = z.object({
  id: UUID,
  name: z.string(),
});

const venueRowSchema = z.object({
  id: UUID,
  business_id: UUID,
  name: z.string(),
});

const catalogRowSchema = z.object({
  approval_id: UUID,
  producer_name: z.string(),
  wine_name: z.string(),
  vintage_kind: z.enum(["unknown", "non_vintage", "year"]),
  vintage_year: z.number().int().nullable(),
  package_kind: z.string(),
  volume_ml: z.number().int().positive(),
  country_code: z.string().nullable(),
});

type GrantRow = z.infer<typeof grantRowSchema>;
type BusinessRow = z.infer<typeof businessRowSchema>;
type VenueRow = z.infer<typeof venueRowSchema>;

type CatalogContext = {
  businessId: string;
  businessName: string;
  venueId: string;
  venueName: string;
  role: GrantRow["role_label"];
};

type RequestedContext =
  | { kind: "none" }
  | { kind: "invalid" }
  | { kind: "selected"; businessId: string; venueId: string };

function json(message: string, status: number, code?: string): Response {
  return Response.json(code ? { message, code } : { message }, { status, headers: NO_STORE });
}
const MAX_CATALOG_ROWS = 10_000;
const MAX_PAGE_ROWS = 1000;
// Only the unpaged form (no ?limit/?cursor) keeps this bound. Paged reads have no total limit.
// The unpaged 503 is kept deliberately: an external or older caller that omits
// ?limit/?cursor must be refused rather than handed a silently truncated
// catalog. No in-repo caller uses the unpaged form (receiving-api sends limit=1).
// Paging across requests is NOT a snapshot: an approval inserted below the
// cursor, withdrawn, or crossing its effective dates mid-walk can be missed or
// stale. "Exact" holds only for a catalog that does not change during the walk.
const CATALOG_TOO_LARGE = "This venue's approved catalog exceeds the 10,000-row limit for an unpaged read; use ?limit and ?cursor to page it.";

type PageRequest = { kind: "all" } | { kind: "page"; limit: number; cursor?: string } | { kind: "invalid" };

function pageRequest(request: Request): PageRequest {
  const params = new URL(request.url).searchParams;
  const limits = params.getAll("limit");
  const cursors = params.getAll("cursor");
  if (limits.length === 0 && cursors.length === 0) return { kind: "all" };
  if (limits.length > 1 || cursors.length > 1) return { kind: "invalid" };
  let limit = MAX_PAGE_ROWS;
  if (limits.length === 1) {
    if (!/^[0-9]{1,4}$/.test(limits[0])) return { kind: "invalid" };
    limit = Number(limits[0]);
    if (limit < 1 || limit > MAX_PAGE_ROWS) return { kind: "invalid" };
  }
  if (cursors.length === 1) {
    if (!UUID.safeParse(cursors[0]).success) return { kind: "invalid" };
    return { kind: "page", limit, cursor: cursors[0].toLowerCase() };
  }
  return { kind: "page", limit };
}

function contextRequired(contexts: CatalogContext[]): Response {
  return Response.json({
    code: "pilot_context_required",
    message: "Select a business and venue.",
    contexts,
  }, { status: 409, headers: NO_STORE });
}

function authUnavailable(error: { status?: number } | null): boolean {
  return error?.status === 0 || (error?.status ?? 0) >= 500;
}

function requestedContext(request: Request): RequestedContext {
  const params = new URL(request.url).searchParams;
  const businessIds = params.getAll("businessId");
  const venueIds = params.getAll("venueId");
  if (businessIds.length === 0 && venueIds.length === 0) return { kind: "none" };
  if (businessIds.length !== 1 || venueIds.length !== 1) return { kind: "invalid" };

  const parsed = z.object({ businessId: REQUESTED_UUID, venueId: REQUESTED_UUID }).safeParse({
    businessId: businessIds[0],
    venueId: venueIds[0],
  });
  return parsed.success ? { kind: "selected", ...parsed.data } : { kind: "invalid" };
}

function resolveContexts(
  grants: GrantRow[],
  businesses: BusinessRow[],
  venues: VenueRow[],
): CatalogContext[] {
  const businessNames = new Map(businesses.map((business) => [business.id, business.name]));
  const contexts = new Map<string, CatalogContext>();

  for (const venue of venues) {
    const businessName = businessNames.get(venue.business_id);
    if (!businessName) continue;

    const coveringGrants = grants.filter((grant) =>
      grant.revoked_at === null
      && grant.tenant_kind === "business"
      && grant.tenant_id === venue.business_id
      && grant.can_view_catalog
      && (grant.scope_kind === "business_all"
        || (grant.scope_kind === "venue" && grant.venue_id === venue.id)));
    const coveringGrant = coveringGrants.find((grant) => grant.scope_kind === "venue")
      ?? coveringGrants.find((grant) => grant.scope_kind === "business_all");
    if (!coveringGrant) continue;

    contexts.set(`${venue.business_id}:${venue.id}`, {
      businessId: venue.business_id,
      businessName,
      venueId: venue.id,
      venueName: venue.name,
      role: coveringGrant.role_label,
    });
  }

  return [...contexts.values()].sort((left, right) =>
    left.businessName.localeCompare(right.businessName)
    || left.venueName.localeCompare(right.venueName)
    || left.businessId.localeCompare(right.businessId)
    || left.venueId.localeCompare(right.venueId));
}

export async function GET(request: Request): Promise<Response> {
  try {
    // Generated types predate 0152; parse projection rows below, as the
    // receiving adapters do, until guarded candidate type generation runs.
    const supabase: ReceivingDb = await createClient();
    const authenticated = await supabase.auth.getUser();
    if (authenticated.error || !authenticated.data.user) {
      noteFailure(authenticated.error);
      return json(
        authUnavailable(authenticated.error) ? "Pilot data is temporarily unavailable." : "Sign in required.",
        authUnavailable(authenticated.error) ? 503 : 401,
      );
    }

    const paging = pageRequest(request);
    if (paging.kind === "invalid") return json("Select a valid catalog page.", 400);
    const selection = requestedContext(request);
    if (selection.kind === "invalid") {
      return json("Select a valid business and venue.", 400);
    }

    // Each relation is read as the authenticated user. Canonical RLS resolves
    // the actor and limits both grants and venues; query parameters never grant
    // authority by themselves.
    const [grantResult, businessResult, venueResult] = await Promise.all([
      supabase.from("scope_grants")
        .select("tenant_id,tenant_kind,scope_kind,venue_id,role_label,can_view_catalog,revoked_at")
        .eq("tenant_kind", "business")
        .eq("can_view_catalog", true)
        .is("revoked_at", null),
      supabase.from("tenants").select("id,name").eq("kind", "business"),
      supabase.from("venues").select("id,name,business_id"),
    ]);
    if (grantResult.error || businessResult.error || venueResult.error) {
      noteFailure(grantResult.error ?? businessResult.error ?? venueResult.error);
      return json("Pilot data is temporarily unavailable.", 503);
    }

    const parsedGrants = z.array(grantRowSchema).safeParse(grantResult.data);
    const parsedBusinesses = z.array(businessRowSchema).safeParse(businessResult.data);
    const parsedVenues = z.array(venueRowSchema).safeParse(venueResult.data);
    if (!parsedGrants.success || !parsedBusinesses.success || !parsedVenues.success) {
      noteFailure(parsedGrants.error ?? parsedBusinesses.error ?? parsedVenues.error);
      return json("Pilot data is temporarily unavailable.", 503);
    }

    const contexts = resolveContexts(
      parsedGrants.data,
      parsedBusinesses.data,
      parsedVenues.data,
    );
    if (contexts.length === 0) return json("Pilot access is not assigned.", 403);

    let context: CatalogContext | undefined;
    if (selection.kind === "selected") {
      context = contexts.find((candidate) =>
        candidate.businessId === selection.businessId
        && candidate.venueId === selection.venueId);
      if (!context) return json("Pilot access is not assigned.", 403);
    } else if (contexts.length === 1) {
      [context] = contexts;
    } else {
      return contextRequired(contexts);
    }

    const catalog: z.infer<typeof catalogRowSchema>[] = [];
    // A paged read collects one row past the page to know exactly whether more exist.
    const wanted = paging.kind === "page" ? paging.limit + 1 : Infinity;
    let cursor: string | undefined = paging.kind === "page" ? paging.cursor : undefined;
    while (catalog.length < wanted) {
      const size = Math.min(MAX_PAGE_ROWS, wanted - catalog.length);
      let query = supabase.from("pilot_v1_approved_catalog").select(
        "approval_id,producer_name,wine_name,vintage_kind,vintage_year,package_kind,volume_ml,country_code",
      ).eq("business_id", context.businessId).eq("venue_id", context.venueId)
        .order("approval_id").range(0, size - 1);
      if (cursor !== undefined) query = query.gt("approval_id", cursor);
      const page = await query;
      if (page.error) { noteFailure(page.error); return json("Pilot data is temporarily unavailable.", 503); }
      const parsed = z.array(catalogRowSchema).safeParse(page.data ?? []);
      if (!parsed.success) { noteFailure(parsed.error); return json("Pilot data is temporarily unavailable.", 503); }
      if (parsed.data.length === 0) break; // a short page is not an end marker under a hosted row cap
      const rows = parsed.data.slice(0, wanted - catalog.length);
      const next = rows[rows.length - 1].approval_id;
      if (paging.kind === "all" && catalog.length + rows.length > MAX_CATALOG_ROWS) {
        noteFailure(null, "CATALOG_TOO_LARGE");
        return json(CATALOG_TOO_LARGE, 503, "catalog_too_large");
      }
      if (cursor !== undefined && rows[0].approval_id <= cursor) { noteFailure(null, "CATALOG_CURSOR_STALLED"); return json("Pilot data is temporarily unavailable.", 503); }
      catalog.push(...rows);
      cursor = next;
    }
    let nextCursor: string | null = null;
    if (paging.kind === "page") {
      if (catalog.length > paging.limit) {
        catalog.length = paging.limit;
        nextCursor = catalog[catalog.length - 1].approval_id;
      }
    }
    // Paged reads keep keyset (approval_id) order so a cursor stays exact; the unpaged form keeps its display order.
    if (paging.kind === "all") catalog.sort((a, b) => a.producer_name.localeCompare(b.producer_name)
      || a.wine_name.localeCompare(b.wine_name) || a.volume_ml - b.volume_ml
      || a.approval_id.localeCompare(b.approval_id));
    return Response.json({
      scope: { ...context, actorUserId: authenticated.data.user.id },
      catalog: catalog.map((row) => ({
        approvalId: row.approval_id,
        producerName: row.producer_name,
        wineName: row.wine_name,
        vintageKind: row.vintage_kind,
        vintageYear: row.vintage_year,
        packageKind: row.package_kind,
        volumeMl: row.volume_ml,
        countryCode: row.country_code,
      })),
      ...(paging.kind === "page" ? { page: { nextCursor } } : {}),
    }, { status: 200, headers: NO_STORE });
  } catch (error) {
    noteFailure(error);
    return json("Pilot data is temporarily unavailable.", 503);
  }
}

export async function HEAD(request: Request): Promise<Response> {
  const response = await GET(request);
  return new Response(null, { status: response.status, headers: response.headers });
}
