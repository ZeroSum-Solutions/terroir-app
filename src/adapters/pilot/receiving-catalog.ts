import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type {
  ApprovedCatalogPort,
  ApprovedCatalogRow,
  AuthorityPort,
  AuthorityRequest,
  PilotScope,
} from "@/domains/pilot/receiving";

/**
 * The read side of the pilot receiving adapters.
 *
 * Every call travels on the caller's OWN authenticated client, and the client
 * is deliberately UNTYPED (`SupabaseClient`, no `Database` generic): the
 * checked-in `src/types/database.ts` predates 0152/0153 and must not be
 * hand-edited — the same reasoning, and the same shape, as
 * `src/test/fixtures/pilot-fresh.ts`.
 */
export type ReceivingDb = SupabaseClient;

/** A transport or projection fault: never a domain rejection, never a denial. */
export class ReceivingAdapterError extends Error {
  constructor(reason: string, options?: { cause?: unknown }) {
    super(reason);
    this.name = "ReceivingAdapterError";
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}

/** The columns the domain's `ApprovedCatalogRow` needs, as the view names them. */
const CATALOG_COLUMNS =
  "approval_id,business_id,venue_id,package_id,package_kind,volume_ml,release_id,"
  + "vintage_kind,vintage_year,wine_id,wine_name,producer_id,producer_name,country_code";

const catalogRowSchema = z.object({
  approval_id: z.string(),
  business_id: z.string(),
  venue_id: z.string(),
  package_id: z.string(),
  package_kind: z.string(),
  volume_ml: z.number().int().positive(),
  release_id: z.string(),
  vintage_kind: z.enum(["unknown", "non_vintage", "year"]),
  vintage_year: z.number().int().nullable(),
  wine_id: z.string(),
  wine_name: z.string(),
  producer_id: z.string(),
  producer_name: z.string(),
  country_code: z.string().nullable(),
});

function toRow(row: z.infer<typeof catalogRowSchema>): ApprovedCatalogRow {
  return {
    approvalId: row.approval_id,
    businessId: row.business_id,
    venueId: row.venue_id,
    packageId: row.package_id,
    packageKind: row.package_kind,
    volumeMl: row.volume_ml,
    releaseId: row.release_id,
    vintageKind: row.vintage_kind,
    vintageYear: row.vintage_year,
    wineId: row.wine_id,
    wineName: row.wine_name,
    producerId: row.producer_id,
    producerName: row.producer_name,
    countryCode: row.country_code,
  };
}

/**
 * Reads `public.pilot_v1_approved_catalog` — the same projection, with the same
 * scope predicates, as `src/app/api/pilot/catalog/route.ts`. RLS decides what
 * the row set is; the predicates only narrow it.
 *
 * There is no total-row bound. Lookup matches on a normalized, token-prefix
 * identity that PostgREST cannot express exactly, so a database-side filter
 * would silently drop or add candidates; the whole venue catalog is read
 * instead, in exact keyset pages (strictly increasing `approval_id`, stopping
 * only on an empty page, so any hosted max_rows is safe). The loop always ends:
 * a page that fails to advance the cursor is refused, and ids are finite.
 * Reading remains a point-in-time walk, not a snapshot.
 */
export async function readApprovedCatalog(
  client: ReceivingDb,
  scope: PilotScope,
  packageId?: string,
): Promise<ApprovedCatalogRow[]> {
  const rows: ApprovedCatalogRow[] = [];
  let cursor: string | undefined;
  for (;;) {
    let query = client.from("pilot_v1_approved_catalog").select(CATALOG_COLUMNS)
      .eq("business_id", scope.businessId).eq("venue_id", scope.venueId);
    if (packageId !== undefined) query = query.eq("package_id", packageId);
    if (cursor !== undefined) query = query.gt("approval_id", cursor);
    const { data, error } = await query.order("approval_id").range(0, 999);
    if (error) throw new ReceivingAdapterError("approved_catalog_unavailable", { cause: error });
    const parsed = z.array(catalogRowSchema).safeParse(data ?? []);
    if (!parsed.success) {
      throw new ReceivingAdapterError("approved_catalog_unreadable", { cause: parsed.error });
    }
    // A short page is not an end marker (a hosted row cap below 1000 would truncate silently): stop only on an empty page.
    if (parsed.data.length === 0) return rows;
    const firstId = parsed.data[0].approval_id, lastId = parsed.data[parsed.data.length - 1].approval_id;
    if (cursor !== undefined && firstId <= cursor) {
      throw new ReceivingAdapterError("approved_catalog_unreadable");
    }
    rows.push(...parsed.data.map(toRow));
    cursor = lastId;
  }
}

/** The read side of `lookupApprovedProduct`, over the approved-catalog view. */
export function createApprovedCatalogAdapter(client: ReceivingDb): ApprovedCatalogPort {
  return { listApproved: (scope) => readApprovedCatalog(client, scope) };
}

const grantRowSchema = z.object({
  tenant_id: z.string(),
  scope_kind: z.enum(["business_all", "venue", "personal"]),
  venue_id: z.string().nullable(),
  revoked_at: z.string().nullable(),
  can_receive: z.boolean(),
  can_correct: z.boolean(),
  enter_cost: z.boolean(),
  view_cost: z.boolean(),
});

type GrantRow = z.infer<typeof grantRowSchema>;

function covers(grant: GrantRow, request: AuthorityRequest): boolean {
  if (grant.revoked_at !== null) return false;
  if (grant.tenant_id !== request.businessId) return false;
  if (grant.scope_kind === "business_all") return true;
  return grant.scope_kind === "venue" && grant.venue_id === request.venueId;
}

/**
 * A pre-flight reading of the actor's own grants.
 *
 * This is NOT the authority boundary. `pilot_commit_receipt` rechecks exactly
 * these columns inside its transaction, with `for update` on the grant row
 * (0153 lines 548-552), and RLS confines `scope_grants` to rows the caller may
 * already see. The adapter reads them so a denial can be shown before a write
 * is attempted, and mirrors the RPC's rule that ONE grant must carry every
 * required capability — a caller cannot assemble authority from two grants.
 *
 * `request.actorId` is deliberately not used as a filter. It is `public.actors.id`
 * — the same row id `scope_internal.current_actor_id()` resolves the session to,
 * carried through `PilotScopeResolution.actorId` from `scope_grants.actor_id`
 * (0152:497-499 confines those rows to the caller's own actor). Because RLS has
 * already limited this query to that actor's grants, filtering on it here could
 * only make the pre-flight wrong, never safer; the ledger rechecks the actor it
 * derives itself.
 */
export function createAuthorityAdapter(client: ReceivingDb): AuthorityPort {
  return {
    async decide(request) {
      const { data, error } = await client.from("scope_grants")
        .select("tenant_id,scope_kind,venue_id,revoked_at,can_receive,can_correct,enter_cost,view_cost")
        .eq("tenant_id", request.businessId).is("revoked_at", null)
        // Only grants that can count here: a person with more venues than one answer holds would otherwise be told, now and then, that this right is gone.
        .or(`scope_kind.eq.business_all,and(scope_kind.eq.venue,venue_id.eq.${request.venueId})`);
      if (error) throw new ReceivingAdapterError("scope_grants_unavailable", { cause: error });
      const parsed = z.array(grantRowSchema).safeParse(data ?? []);
      if (!parsed.success) {
        throw new ReceivingAdapterError("scope_grants_unreadable", { cause: parsed.error });
      }
      const allowed = parsed.data.some((grant) =>
        covers(grant, request) && request.required.every((capability) => grant[capability]));
      return { allowed };
    },
  };
}
