// Fresh-profile pilot fixture: the local candidate stack that `pnpm
// db:bootstrap` builds from empty (`terroir-rebuild-local`, loopback ports
// 58321 (API) / 58322 (Postgres); PLAN.md Phase 0), governed by migrations 0152_scope_foundation.sql and
// 0153_stock_ledger.sql. This module is DISJOINT from src/test/fixtures/pilot.ts,
// which pins the retained candidate (58321/58322) and its legacy `pilot_*`
// service_role provisioning path — a path 0152 revokes outright:
//
//   supabase/migrations/0152_scope_foundation.sql:548-570 REVOKEs ALL on
//   pilot_groups/pilot_businesses/pilot_venues/pilot_actor_grants and the
//   catalog tables from PUBLIC, anon, authenticated AND service_role, then
//   re-grants only SELECT to `authenticated`. The new canonical tables
//   (actors, tenants, operating_groups, businesses, personal_contexts,
//   venues, scope_grants — lines 65-158) receive the same treatment: SELECT
//   only, to `authenticated` and to the migration-local `scope_authorizer`
//   role (lines 360-372, 494-503). No migration anywhere GRANTs INSERT on
//   any of these tables to service_role, authenticated or anon — see
//   docs/plans/2026-09-08-session-checkpoint/outputs/
//   database-remaining-execution-readiness.md, "Shared C5/C8 live consumer
//   gap": provisioning must go "through the controller's private PostgreSQL
//   connection", not service-role table DML.
//
// PROVISIONING AUTHORITY (read this before adding a table):
//   - Auth users: created through the local GoTrue admin surface
//     (`admin.auth.admin.createUser`), exactly as pilot.ts does. That surface
//     is independent of Postgres table grants and is not touched by 0152.
//   - Canonical scope rows (actors/tenants/operating_groups/businesses/
//     venues/scope_grants) and synthetic catalog rows (pilot_producers/
//     pilot_wines/pilot_releases/pilot_packages/pilot_catalog_approvals/
//     pilot_approval_costs): NO Supabase client role (anon, authenticated,
//     service_role) has INSERT on these tables after 0152/0153. The only
//     write authority is the Postgres role that owns the schema (the
//     superuser identity behind FRESH_CANDIDATE_DB_URL). This module shells
//     out to `psql` against that connection string for those rows — the
//     same "controller's private PostgreSQL connection" the readiness doc
//     calls for — and never attempts it through the supabase-js
//     service-role client. If a future migration revokes owner-level DML
//     too (unlikely; that is the schema owner), there is NO permitted
//     provisioning path left, and this module must fail closed rather than
//     fall back to a client role.
//   - `public.pilot_commit_receipt` (0153_stock_ledger.sql:477-722) is a
//     SECURITY DEFINER RPC granted EXECUTE to `authenticated`
//     (line 721) that mutates stock/receipt tables on behalf of a caller who
//     already holds a scope grant. It is a legitimate write path for stock
//     data, but it is NOT a provisioning path for scope/catalog rows
//     themselves — it requires them to already exist. Out of scope here;
//     a future stock-ledger fixture should call it as the authenticated
//     actor, never as service_role.
//
// REQUIRED ENVIRONMENT (read only when RUN_PILOT_FRESH_LIVE_TESTS=1; no
// defaults, and no value may resolve to any port but the bootstrapped
// 58321/58322 stack, or to a legacy/hosted target; only `pnpm verify:phase`
// sets them, with the verification marker loadFreshRuntimeEnv requires):
//   FRESH_CANDIDATE_API_URL           e.g. http://127.0.0.1:58321
//   FRESH_CANDIDATE_DB_URL            e.g. postgresql://postgres:postgres@127.0.0.1:58322/postgres
//                                     (a direct Postgres connection string
//                                     for the owner-level `psql` shellout
//                                     above — never passed to supabase-js)
//   FRESH_CANDIDATE_DB_OWNER_ROLE     the exact Postgres role FRESH_CANDIDATE_DB_URL
//                                     authenticates as (e.g. "postgres"). Neither
//                                     the fresh profile's plan nor the local-stack
//                                     runbook name a fresh-specific owner role, so
//                                     this is required explicitly rather than
//                                     assumed/defaulted, and is re-verified live
//                                     (see runOwnerSql in ./pilot-fresh-sql) before
//                                     any provisioning statement runs.
//   FRESH_CANDIDATE_DB_NAME           the exact database name in FRESH_CANDIDATE_DB_URL
//                                     (e.g. "postgres"), likewise undocumented
//                                     upstream and therefore required explicitly.
//   FRESH_CANDIDATE_PUBLISHABLE_KEY   the fresh profile's anon/publishable key
//   FRESH_CANDIDATE_SERVICE_ROLE_KEY  the fresh profile's service_role key,
//                                     used ONLY for the GoTrue admin API
//                                     (auth.admin.createUser), never for
//                                     table reads/writes in this module
//
// WHAT THIS FIXTURE PROVISIONS (all through the owner-role psql session): seven
// Auth users, one per PilotFreshActorName; one operating group, two business
// tenants, three venues; one actor row per Auth user; six scope grants whose
// capabilities are per-actor (a1 can_receive only — the no-cost receiving
// operator the receiving journey signs in as; a1Cost adds enter_cost/view_cost
// and can_correct; a2 and b1 catalog rights alone, so a receiving denial is
// about capability rather than a missing grant; revoked keeps can_receive so
// revocation is what denies it; agent has catalog visibility only on A1 and has
// its auto-created legacy owner membership stripped; noGrant has no grant); and
// one approved product (producer -> wine -> release -> package -> catalog
// approval -> approval cost) in business A / venue A1, so
// `pilot_v1_approved_catalog` is non-empty for a1, a1Cost and agent and the
// cost projection is a1Cost's alone.
//
// Each Auth signup also fires handle_new_user(), which creates a restaurant, an
// owner membership and seven reason codes; cleanup() removes them by this run's
// memberships before the users go (see buildSignupCleanupSql).
//
// It cannot un-provision a COMMITTED receive: 0153's history is immutable for
// every role. See ./pilot-fresh-cleanup-sql.ts and `cleanup()` below.
//
// Identity prefix: this fixture's synthetic UUIDs all begin with the
// reserved-and-documented block `f153a000` — disjoint from TAP's
// `f1538000`, C5's `f1538500`, C6's `f1539000` and C7's `c73`.
//
// This module is split to stay under the repo's file-size budget:
// ./pilot-fresh-env.ts (env parsing/validation, URL/port/owner/db checks,
// isDisjointFromReserved, freshId, constants), ./pilot-fresh-sql.ts (SQL
// literal helpers, runOwnerSql, the provisioning and revoke builders),
// ./pilot-fresh-cleanup-sql.ts (cleanup SQL, the retained-ledger guard and its
// verification) and this file (the fixture factory + public API). Every export
// the tests import is re-exported from here.

import { randomBytes } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  FRESH_CANDIDATE,
  FRESH_ID_PREFIX,
  RESERVED_ID_PREFIXES,
  freshId,
  isDisjointFromReserved,
  loadFreshRuntimeEnv,
  parseFreshRuntimeEnv,
  type Actor,
  type FreshRuntime,
  type PilotFreshActorName,
} from "./pilot-fresh-env";
import {
  buildCleanupSql,
  buildSignupCleanupSql,
  retainedLedgerOutcome,
  signupRestaurantName,
  type PilotFreshCleanupOutcome,
} from "./pilot-fresh-cleanup-sql";
import {
  buildProvisioningSql,
  buildRevokeSql,
  runOwnerSql,
} from "./pilot-fresh-sql";

export {
  FRESH_CANDIDATE,
  FRESH_ID_PREFIX,
  RESERVED_ID_PREFIXES,
  freshId,
  isDisjointFromReserved,
  loadFreshRuntimeEnv,
  parseFreshRuntimeEnv,
};
export type { FreshRuntime, PilotFreshActorName, PilotFreshCleanupOutcome };

// The checked-in src/types/database.ts is generated from the pre-0152/0153
// schema and does not yet declare actors/tenants/operating_groups/
// businesses/venues/scope_grants (tracked as the C8 generation gap in
// docs/plans/2026-09-08-session-checkpoint/outputs/
// database-remaining-execution-readiness.md). That file must never be
// hand-edited, so this fixture's clients are deliberately untyped rather
// than typed against a Database shape that would misrepresent the fresh
// schema. Once fresh-profile type generation lands, callers should switch
// to SupabaseClient<Database> the way src/test/fixtures/pilot.ts does.
type FreshDb = SupabaseClient;

export type PilotFreshFixture = {
  runId: string;
  actors: Record<PilotFreshActorName, Actor>;
  ids: {
    businesses: { a: string; b: string };
    venues: { a1: string; a2: string; b1: string };
    /**
     * The single approved product this run publishes into business A / venue
     * A1 — the Foucault Clos Rougeard 2019 750 ml bottle the receiving journey
     * searches for (e2e/pilot-receiving.test.ts).
     */
    catalog: {
      producerId: string;
      wineId: string;
      releaseId: string;
      packageId: string;
      approvalId: string;
    };
  };
  createAnonymousClient(): FreshDb;
  createJwtClient(actor: PilotFreshActorName):
    Promise<{ client: FreshDb; accessToken: string }>;
  revoke(actor: "revoked"): Promise<void>;
  /**
   * Deletes every row and Auth user this fixture created (owner-SQL delete
   * of the restaurants, memberships and reason codes the signups provisioned,
   * then of the run's scope/catalog rows, then GoTrue admin deletion of each
   * Auth user), so repeated live runs stay idempotent and self-cleaning
   * rather than accumulating rows in the fresh profile.
   *
   * Answers `retained` instead when the run committed through
   * `pilot_commit_receipt`: 0153's history triggers refuse a delete from every
   * role (see ./pilot-fresh-cleanup-sql), those rows pin the scope and catalog
   * rows above them, and the Auth users stay too because `actors.auth_user_id`
   * is ON DELETE SET NULL. Reruns are still safe — every identity is per-run —
   * so this is reported, not thrown. The signup rows are removed either way.
   */
  cleanup(): Promise<PilotFreshCleanupOutcome>;
};

export async function createPilotFreshFixture(): Promise<PilotFreshFixture> {
  const runtime = loadFreshRuntimeEnv();
  const admin = createClient(runtime.apiUrl, runtime.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const publishableKey = runtime.publishableKey;
  const runId = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;

  const names: PilotFreshActorName[] = ["a1", "a1Cost", "a2", "b1", "revoked", "noGrant", "agent"];
  const actors = {} as Record<PilotFreshActorName, Actor>;
  // Removes what the given signups provisioned (handle_new_user's restaurant,
  // membership and reason codes) in one owner transaction. Returns the failure
  // instead of throwing so every caller can still attempt its other steps.
  const removeSignupRows = (created: PilotFreshActorName[]): string | null => {
    if (created.length === 0) return null;
    try {
      runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, buildSignupCleanupSql(created.map((name) => ({
        userId: actors[name].id,
        restaurantName: signupRestaurantName(runId, name),
      }))));
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
  // Attempts every deletion and returns the names that failed, thrown or returned.
  const deleteAuthUsers = async (created: PilotFreshActorName[]): Promise<string[]> => {
    const failed: string[] = [];
    for (const name of created) {
      const result = await admin.auth.admin.deleteUser(actors[name].id)
        .catch((error: unknown) => ({ error }));
      if (result.error) failed.push(`"${name}"`);
    }
    return failed;
  };
  let ids: ReturnType<typeof buildProvisioningSql>["ids"];
  try {
  for (const name of names) {
    const email = `pilot-fresh-${runId}-${name.toLowerCase()}@example.test`;
    const password = `Terroir1-${randomBytes(24).toString("base64url")}!`;
    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { restaurant_name: signupRestaurantName(runId, name) },
    });
    if (error || !data.user) {
      throw new Error("Fresh pilot fixture Auth creation failed; details redacted.");
    }
    actors[name] = { id: data.user.id, email, password };
  }

  const built = buildProvisioningSql(runId, names, actors);
  ids = built.ids;
  runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, built.sql);
  } catch (error) {
    // Setup failed part-way: the provisioning transaction rolled back, so only
    // the Auth users created so far and their signup rows exist. Remove those,
    // and report a cleanup failure next to the setup failure, never instead of it.
    const created = names.filter((name) => actors[name] !== undefined);
    const signupFailure = removeSignupRows(created);
    // Users stay when their signup rows could not be removed: their memberships
    // are what scopes a retry to this run.
    const failedUsers = signupFailure === null ? await deleteAuthUsers(created) : [];
    const problems = [
      ...(signupFailure === null ? [] : [`signup rows were not removed (${signupFailure})`]),
      ...(failedUsers.length === 0 ? [] : [`Auth user(s) ${failedUsers.join(", ")} were not deleted`]),
    ];
    if (problems.length === 0) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message} Cleanup after the failed setup also failed: ${problems.join("; ")}.`, { cause: error });
  }

  const { businesses, venues, actorRowIds, groupId, catalog } = ids;

  return {
    runId,
    actors,
    ids: { businesses, venues, catalog },
    createAnonymousClient() {
      return createClient(runtime.apiUrl, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
    },
    async createJwtClient(actorName) {
      const actor = actors[actorName];
      const loginClient = createClient(runtime.apiUrl, publishableKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await loginClient.auth.signInWithPassword({
        email: actor.email,
        password: actor.password,
      });
      if (error || !data.session?.access_token || data.user.id !== actor.id) {
        throw new Error("Fresh pilot fixture password sign-in failed.");
      }
      const accessToken = data.session.access_token;
      const verified = await loginClient.auth.getUser(accessToken);
      if (verified.error || verified.data.user.id !== actor.id) {
        throw new Error("Fresh pilot fixture Auth actor verification failed.");
      }
      return {
        accessToken,
        client: createClient(runtime.apiUrl, publishableKey, {
          auth: { persistSession: false, autoRefreshToken: false },
          global: { headers: { Authorization: `Bearer ${accessToken}` } },
        }),
      };
    },
    async revoke(actorName) {
      const actor = actors[actorName];
      runOwnerSql(runtime.dbUrl, runtime.dbOwnerRole, buildRevokeSql(actor.id));
    },
    async cleanup() {
      // Signup rows first, in their own transaction: they hang off the Auth users,
      // not the scope rows, so a retained ledger does not keep them.
      const signupFailure = removeSignupRows(names);
      let retained: PilotFreshCleanupOutcome | null = null;
      try {
        runOwnerSql(
          runtime.dbUrl,
          runtime.dbOwnerRole,
          buildCleanupSql({ groupId, businesses, venues, actorRowIds, catalog }),
        );
      } catch (error) {
        retained = retainedLedgerOutcome(error);
        if (retained === null) {
          if (signupFailure === null) throw error;
          throw new Error(`${error instanceof Error ? error.message : String(error)} Signup rows were not removed either: ${signupFailure}`);
        }
        console.warn(`[pilot-fresh] cleanup retained rows: ${retained.detail}`);
      }
      if (signupFailure !== null) {
        // The Auth users are kept: their memberships are what scopes a retry to this run.
        throw new Error(`Fresh pilot fixture cleanup could not remove this run's signup rows: ${signupFailure}`);
      }
      if (retained !== null) return retained;
      // Attempt every deletion, then report all failures at once so a rerun
      // never collides on actors an earlier failure left behind.
      const failed = await deleteAuthUsers(names);
      if (failed.length > 0) {
        throw new Error(
          `Fresh pilot fixture cleanup failed to delete Auth user(s) ${failed.join(", ")}; details redacted.`,
        );
      }
      return { kind: "removed" };
    },
  };
}
