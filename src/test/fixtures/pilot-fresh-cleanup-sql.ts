// Cleanup SQL for the fresh-profile pilot fixture, split out of
// ./pilot-fresh-sql.ts to keep both files inside the repo's file-size budget.
// See ./pilot-fresh.ts for the module header (provisioning authority,
// required-env documentation).
//
// WHY THIS IS NOT JUST A LIST OF DELETES. A run that only reads is fully
// reversible: every row it wrote is a scope or catalog row this fixture owns.
// A run that COMMITS — the receiving journey calling
// `public.pilot_commit_receipt` — is not. 0153 makes its history permanent:
//
//   stock_internal.immutable_history() (0153:262) is `raise exception using
//   errcode='23514', message='STOCK_HISTORY_IMMUTABLE'`, wired as a row-level
//   `before update or delete` trigger on stock_operations, receipts,
//   receipt_lines, receipt_line_dispositions, stock_lots, stock_movements,
//   stock_postings and receipt_money_components (0153:264-271).
//
// Row triggers fire for every role, the table owner and a superuser included;
// only `ALTER TABLE … DISABLE TRIGGER` or `session_replication_role='replica'`
// would step around them, and this fixture does neither — defeating the
// ledger's central invariant to tidy a test profile would make every later
// immutability claim untestable.
//
// Those rows then pin everything upstream through ON DELETE RESTRICT:
// stock_operations -> tenants/actors/venues/scope_grants (0153:57-76),
// receipts -> actors and custody_locations (0153:85-100), receipt_lines ->
// pilot_catalog_approvals and pilot_packages (0153:106-121), stock_lots ->
// pilot_packages (0153:142). So after a committed receive there is nothing
// left for this fixture to delete: the first statement would fail on a
// RESTRICT and the namespace verification would never run.
//
// The honest behaviour, therefore, is to look BEFORE deleting. When no ledger
// row belongs to this run, cleanup is exactly what it always was. When one
// does, the transaction raises FRESH_LEDGER_RETAINED naming every table and
// count, deletes nothing (there is nothing it could), and the caller reports
// the retention instead of pretending the profile is clean. Reruns stay safe
// because every identity is per-run: see freshId in ./pilot-fresh-env.

import { sqlLiteral, type ProvisioningIds } from "./pilot-fresh-sql";

/** Prefix of the error a retained-ledger cleanup raises. */
export const LEDGER_RETAINED_MARKER = "FRESH_LEDGER_RETAINED";

export type PilotFreshRetained = { kind: "retained"; detail: string };

export type PilotFreshCleanupOutcome = { kind: "removed" } | PilotFreshRetained;

/**
 * Every 0153 table a committed receive or correction writes, with the column
 * that ties its rows to a business tenant. `custody_locations` names that
 * column `tenant_id`; everything else names it `owner_tenant_id`. 0170's
 * proposal events are append-only too, so a run that proposed is retained.
 */
const LEDGER_TABLES: [table: string, tenantColumn: string][] = [
  ["agent_proposal_events", "owner_tenant_id"],
  ["custody_locations", "tenant_id"],
  ["receipt_line_dispositions", "owner_tenant_id"],
  ["receipt_lines", "owner_tenant_id"],
  ["receipt_money_components", "owner_tenant_id"],
  ["receipts", "owner_tenant_id"],
  ["stock_accounts", "owner_tenant_id"],
  ["stock_balances", "owner_tenant_id"],
  ["stock_lots", "owner_tenant_id"],
  ["stock_movements", "owner_tenant_id"],
  ["stock_operations", "owner_tenant_id"],
  ["stock_postings", "owner_tenant_id"],
];

/**
 * A guard that counts this run's ledger rows and refuses to go further if any
 * exist. It runs FIRST, inside runOwnerSql's single transaction, so a retained
 * run reports precise table counts rather than a bare foreign-key violation
 * from whichever DELETE happened to be written first.
 *
 * The scope is the run's own tenants, not the `f153a000` prefix: the ledger
 * mints its own `gen_random_uuid()` identifiers, so its rows are ours by
 * ownership and never by id shape.
 */
export function buildLedgerRetentionSql(businessIdList: string): string {
  const counts = LEDGER_TABLES.map(([table, column]) =>
    `    SELECT '${table}' AS name, count(*) AS n FROM public.${table}\n`
    + `      WHERE ${column} IN (${businessIdList})`).join("\n    UNION ALL\n");
  return `
DO $ledger_retained$
DECLARE
  detail text;
BEGIN
  SELECT string_agg(format('%s=%s', counted.name, counted.n), ', ' ORDER BY counted.name)
    INTO detail
  FROM (
${counts}
  ) counted
  WHERE counted.n > 0;
  IF detail IS NOT NULL THEN
    RAISE EXCEPTION '${LEDGER_RETAINED_MARKER}: 0153 history is immutable for every role; these rows stay: %', detail;
  END IF;
END
$ledger_retained$;`.trim();
}

/**
 * Builds the owner-role cleanup SQL: the retained-ledger guard above, then a
 * delete of every row this run provisioned, children before parents per the
 * RESTRICT FKs in supabase/migrations/0152_scope_foundation.sql:
 *   scope_grants.actor_id/granted_by_actor_id/revoked_by_actor_id -> actors(id)
 *   scope_grants_tenant_fk           -> tenants(id, kind)
 *   scope_grants_venue_tenant_fk     -> venues(id, business_id)
 *   venues.business_id               -> businesses(id)
 *   businesses.group_id              -> operating_groups(id)
 *   businesses_tenant_fk             -> tenants(id, kind)
 * plus the catalog chain from 0151, whose approvals 0152:561-566 re-points at
 * public.venues(id, business_id) ON DELETE RESTRICT — so the approval (and the
 * cost that cascades from it) must go BEFORE the venues, and the package,
 * release, wine and producer follow it:
 *   pilot_approval_costs.approval_id -> pilot_catalog_approvals(id) [CASCADE]
 *   pilot_catalog_approvals.package_id -> pilot_packages(id)
 *   pilot_catalog_approvals(venue_id, business_id) -> venues(id, business_id)
 *   pilot_packages.release_id -> pilot_releases(id) -> pilot_wines(id)
 *     -> pilot_producers(id)
 * so: scope_grants and the catalog first, then venues, then businesses, then
 * tenants and operating_groups, then actors last. It ends with a count check
 * over THIS run's own ids that fails the transaction closed if any row of this
 * run is somehow left behind. It must not count the whole f153a000 namespace:
 * an earlier run that committed a receipt keeps its (immutable, see the header)
 * rows there for good, and a namespace count would fail every later run on the
 * shared stack with FRESH_CLEANUP_INCOMPLETE until `pnpm db:bootstrap
 * --recreate`. Rows of another run are not this run's to verify.
 */
export function buildCleanupSql(ids: ProvisioningIds): string {
  const actorRowIdList = Object.values(ids.actorRowIds).map(sqlLiteral).join(", ");
  const venueIdList = [ids.venues.a1, ids.venues.a2, ids.venues.b1].map(sqlLiteral).join(", ");
  const businessIdList = [ids.businesses.a, ids.businesses.b].map(sqlLiteral).join(", ");
  const { producerId, wineId, releaseId, packageId, approvalId } = ids.catalog;
  return `
${buildLedgerRetentionSql(businessIdList)}

DELETE FROM public.scope_grants WHERE actor_id IN (${actorRowIdList});
DELETE FROM public.pilot_approval_costs WHERE approval_id = ${sqlLiteral(approvalId)};
DELETE FROM public.pilot_catalog_approvals WHERE id = ${sqlLiteral(approvalId)};
DELETE FROM public.pilot_packages WHERE id = ${sqlLiteral(packageId)};
DELETE FROM public.pilot_releases WHERE id = ${sqlLiteral(releaseId)};
DELETE FROM public.pilot_wines WHERE id = ${sqlLiteral(wineId)};
DELETE FROM public.pilot_producers WHERE id = ${sqlLiteral(producerId)};
DELETE FROM public.venues WHERE id IN (${venueIdList});
DELETE FROM public.businesses WHERE id IN (${businessIdList});
DELETE FROM public.tenants WHERE id IN (${businessIdList});
DELETE FROM public.operating_groups WHERE id = ${sqlLiteral(ids.groupId)};
DELETE FROM public.actors WHERE id IN (${actorRowIdList});

DO $cleanup_verify$
DECLARE
  remaining bigint;
BEGIN
  SELECT
      (SELECT count(*) FROM public.scope_grants WHERE actor_id IN (${actorRowIdList}))
    + (SELECT count(*) FROM public.actors WHERE id IN (${actorRowIdList}))
    + (SELECT count(*) FROM public.venues WHERE id IN (${venueIdList}))
    + (SELECT count(*) FROM public.businesses WHERE id IN (${businessIdList}))
    + (SELECT count(*) FROM public.tenants WHERE id IN (${businessIdList}))
    + (SELECT count(*) FROM public.operating_groups WHERE id = ${sqlLiteral(ids.groupId)})
    + (SELECT count(*) FROM public.pilot_producers WHERE id = ${sqlLiteral(producerId)})
    + (SELECT count(*) FROM public.pilot_wines WHERE id = ${sqlLiteral(wineId)})
    + (SELECT count(*) FROM public.pilot_releases WHERE id = ${sqlLiteral(releaseId)})
    + (SELECT count(*) FROM public.pilot_packages WHERE id = ${sqlLiteral(packageId)})
    + (SELECT count(*) FROM public.pilot_catalog_approvals WHERE id = ${sqlLiteral(approvalId)})
    + (SELECT count(*) FROM public.pilot_approval_costs WHERE approval_id = ${sqlLiteral(approvalId)})
    INTO remaining;
  IF remaining <> 0 THEN
    RAISE EXCEPTION 'FRESH_CLEANUP_INCOMPLETE: % row(s) of this run remain', remaining;
  END IF;
END
$cleanup_verify$;
`.trim();
}

/**
 * Reads a runOwnerSql failure as a retained-ledger outcome, or null if it was
 * any other failure. runOwnerSql carries psql's stderr into its message, so the
 * guard's table counts survive the trip; only the marker line is kept, because
 * the rest of the stderr is a redacted connection diagnostic.
 */
export function retainedLedgerOutcome(error: unknown): PilotFreshRetained | null {
  const message = error instanceof Error ? error.message : String(error);
  const match = message.match(new RegExp(`${LEDGER_RETAINED_MARKER}:[^\\n]*`));
  return match === null ? null : { kind: "retained", detail: match[0].trim() };
}

// SIGNUP ROWS. Creating an Auth user fires handle_new_user() (0001_auth_boundary.sql,
// last redefined by 0053_reason_codes.sql:66-90): one restaurant named after the
// `restaurant_name` metadata, an owner membership and seven reason codes. Deleting
// the Auth user cascades the membership (0001:44) but not the restaurant, so the
// fixture reads each signup's restaurant id in the owner session right after the
// signup, and cleanup deletes exactly those restaurants BEFORE the users go; their
// memberships, reason codes and other children cascade (0053:11).

/** The restaurant name handle_new_user() gives one fixture signup. */
export function signupRestaurantName(runId: string, name: string): string {
  return `Pilot Fresh ${runId} ${name}`;
}

export type FixtureSignup = { userId: string; restaurantId: string; restaurantName: string };

/**
 * Owner-role SQL that removes what this run's signups provisioned and nothing
 * else: exactly the restaurant ids captured at signup, each only under the name
 * that signup gave it and only while no other user belongs to it. A verify block
 * then fails the transaction if one of those restaurants or its reason codes is
 * left, or if one of these users still owns a restaurant under its run name (a
 * signup row the capture missed). An id that is already gone counts as removed.
 */
export function buildSignupCleanupSql(signups: FixtureSignup[]): string {
  if (signups.length === 0) throw new Error("buildSignupCleanupSql needs at least one signup.");
  const userIdList = signups.map((signup) => `${sqlLiteral(signup.userId)}::uuid`).join(", ");
  const restaurantIdList = signups.map((signup) => `${sqlLiteral(signup.restaurantId)}::uuid`).join(", ");
  const restaurants = signups
    .map((signup) => `(${sqlLiteral(signup.restaurantId)}::uuid, ${sqlLiteral(signup.restaurantName)})`)
    .join(",\n    ");
  const owners = signups
    .map((signup) => `(${sqlLiteral(signup.userId)}::uuid, ${sqlLiteral(signup.restaurantName)})`)
    .join(",\n    ");
  return `
DELETE FROM public.restaurants r
WHERE (r.id, r.name) IN (
    ${restaurants}
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.memberships other
    WHERE other.restaurant_id = r.id AND other.user_id NOT IN (${userIdList})
  );

DO $signup_verify$
DECLARE
  remaining bigint;
BEGIN
  SELECT
      (SELECT count(*) FROM public.restaurants WHERE id IN (${restaurantIdList}))
    + (SELECT count(*) FROM public.reason_codes WHERE restaurant_id IN (${restaurantIdList}))
    + (SELECT count(*) FROM public.memberships m JOIN public.restaurants r ON r.id = m.restaurant_id
        WHERE (m.user_id, r.name) IN (
    ${owners}
        ))
    INTO remaining;
  IF remaining <> 0 THEN
    RAISE EXCEPTION 'FRESH_SIGNUP_CLEANUP_INCOMPLETE: % signup row(s) of this run remain', remaining;
  END IF;
END
$signup_verify$;
`.trim();
}
