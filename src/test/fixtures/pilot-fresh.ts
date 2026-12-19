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
//                                     (createUser, deleteUser) and for the one
//                                     witness read before each Auth batch and
//                                     write (./pilot-fresh-guarded.ts); never
//                                     for any other table read or any write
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
// verification), ./pilot-fresh-guarded.ts (the guarded owner and HTTP doors, the
// witness and the owner-session Auth checks), ./pilot-fresh-record.ts (the run
// record and its checks) and this file (the fixture factory + public API). Every
// export the tests import is re-exported from here.

import { randomBytes } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { forgetUndo, journalTimestamp, recordUndo } from "../../../scripts/local/live-journal.mjs";

import {
  FRESH_CANDIDATE,
  FRESH_ID_PREFIX,
  NAMES,
  RESERVED_ID_PREFIXES,
  fixtureEmail,
  freshId,
  isDisjointFromReserved,
  loadFreshRuntimeEnv,
  parseFreshRuntimeEnv,
  provisioningIds,
  type Actor,
  type FreshRuntime,
  type PilotFreshActorName,
  type VerifiedRuntime,
} from "./pilot-fresh-env";
import { signupRestaurantName, type PilotFreshCleanupOutcome } from "./pilot-fresh-cleanup-sql";
import { guardedOps, type PilotFreshDeps } from "./pilot-fresh-guarded";
import type { PilotFreshRunRecord } from "./pilot-fresh-record";
import { buildProvisioningSql, buildRevokeSql, grantActiveSql, revokedGrantId, type ProvisioningIds } from "./pilot-fresh-sql";
import { cleanupRun, message, rollbackSetup, throwIfRefused } from "./pilot-fresh-teardown";

export {
  checkPendingPilotFreshRun, checkPilotFreshRun, cleanupPendingPilotFreshRun, cleanupPilotFreshRun, type PendingRun,
} from "./pilot-fresh-teardown";

export {
  FRESH_CANDIDATE,
  FRESH_ID_PREFIX,
  RESERVED_ID_PREFIXES,
  freshId,
  isDisjointFromReserved,
  loadFreshRuntimeEnv,
  parseFreshRuntimeEnv,
};
export type { FreshRuntime, PilotFreshActorName, PilotFreshCleanupOutcome, PilotFreshDeps, PilotFreshRunRecord };

// The checked-in src/types/database.ts is generated from the pre-0152/0153
// schema and does not yet declare the fresh scope tables, and it must never be
// hand-edited, so this fixture's clients are deliberately untyped.
type FreshDb = SupabaseClient;

export type PilotFreshFixture = {
  runId: string;
  actors: Record<PilotFreshActorName, Actor>;
  ids: {
    businesses: { a: string; b: string };
    venues: { a1: string; a2: string; b1: string };
    /** The Foucault Clos Rougeard 2019 750 ml bottle the receiving journey searches for. */
    catalog: ProvisioningIds["catalog"];
  };
  /** Ids for a later cleanup, without passwords. */
  record(): PilotFreshRunRecord;
  /** The runner's marker and cluster id as this fixture first read them. */
  verification(): VerifiedRuntime["verification"];
  /** Clients whose every mutating request passes the guard (./pilot-fresh-guarded). */
  createAnonymousClient(): FreshDb;
  createJwtClient(actor: PilotFreshActorName): Promise<{ client: FreshDb; accessToken: string }>;
  /**
   * Revokes the actor's one venue grant. The revocation is journaled first (a
   * grant_revoked entry: 0152 makes it permanent, so a replay counts it as kept,
   * never restores it) and the entry is dropped once cleanup() succeeded.
   */
  revoke(actor: "revoked"): Promise<void>;
  /**
   * Deletes every row and Auth user this fixture created: the signups' restaurants
   * (with their memberships and reason codes), then the run's scope and catalog
   * rows, then each Auth user after the owner session confirms it is this run's.
   * Every transaction starts with the record check (./pilot-fresh-record). A target
   * already gone counts as done, so a failed cleanup can be run again.
   *
   * Answers `retained` instead when the run committed through
   * `pilot_commit_receipt`: 0153's history triggers refuse a delete from every
   * role (see ./pilot-fresh-cleanup-sql), those rows pin the scope and catalog
   * rows above them, and the Auth users stay too because `actors.auth_user_id`
   * is ON DELETE SET NULL. The signup rows are removed either way.
   */
  cleanup(): Promise<PilotFreshCleanupOutcome>;
};

export async function createPilotFreshFixture(deps: PilotFreshDeps = {}): Promise<PilotFreshFixture> {
  const ops = guardedOps(deps);
  const { runtime } = ops;
  const runId = `${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`;
  const actors = {} as Record<PilotFreshActorName, Actor>;
  const restaurants: Partial<Record<PilotFreshActorName, string>> = {};
  let ids: ProvisioningIds;
  try {
    await deps.onPlanned?.({ runId, systemIdentifier: runtime.verification.systemIdentifier, ids: provisioningIds(runId) });
    await ops.withWitness(async () => {
      for (const name of NAMES) {
        const email = fixtureEmail(runId, name);
        const password = `Terroir1-${randomBytes(24).toString("base64url")}!`;
        const { data, error } = await ops.admin().createUser({
          email, password, email_confirm: true, user_metadata: { restaurant_name: signupRestaurantName(runId, name) },
        });
        throwIfRefused(ops);
        if (error || !data.user) throw new Error("Fresh pilot fixture Auth creation failed; details redacted.");
        actors[name] = { id: data.user.id, email, password };
        // Auth's database is proven per user before the next request goes out.
        if (ops.userState(data.user.id, email) !== "expected") {
          throw new Error(`REFUSING: Auth reported user "${name}" created, but the verified database does not hold it with this run's email.`);
        }
        const restaurantId = ops.signupRestaurant(data.user.id, signupRestaurantName(runId, name));
        if (restaurantId === null) throw new Error(`Fresh pilot fixture signup "${name}" has no restaurant of this run in the verified database.`);
        restaurants[name] = restaurantId;
      }
    });
    const built = buildProvisioningSql(runId, [...NAMES], actors, {
      restaurantId: restaurants.agent!, restaurantName: signupRestaurantName(runId, "agent"),
    });
    await deps.beforeProvisioning?.(actors);
    ids = built.ids;
    ops.owner(built.sql);
  } catch (error) {
    const created = NAMES.filter((name) => actors[name] !== undefined).map((name): [PilotFreshActorName, Actor] => [name, actors[name]]);
    const listed = created.map(([name, actor]) => `"${name}" (${actor.id})`).join(", ");
    const problems = await rollbackSetup(ops, runId, created, restaurants).catch((rollback: unknown) => [
      `the rollback was refused (${message(rollback)})${listed ? `; these Auth user(s) may remain: ${listed}` : ""}`,
    ]);
    if (problems.length === 0) throw error;
    throw new Error(`${message(error)} Cleanup after the failed setup also failed: ${problems.join("; ")}.`, { cause: error });
  }

  const record: PilotFreshRunRecord = {
    runId,
    systemIdentifier: runtime.verification.systemIdentifier,
    authUserIds: Object.fromEntries(NAMES.map((name) => [name, actors[name].id])) as Record<PilotFreshActorName, string>,
    signupRestaurantIds: restaurants as Record<PilotFreshActorName, string>,
    ids,
  };
  const { businesses, venues, catalog } = ids;
  const journalHome = (deps.guard?.env ?? process.env).HOME ?? "";
  const revocations: string[] = [];

  return {
    runId,
    actors,
    ids: { businesses, venues, catalog },
    record: () => structuredClone(record),
    verification: () => runtime.verification,
    createAnonymousClient: () => ops.anon(),
    async createJwtClient(actorName) {
      const actor = actors[actorName];
      const loginClient = ops.anon();
      const { data, error } = await loginClient.auth.signInWithPassword({ email: actor.email, password: actor.password });
      throwIfRefused(ops);
      if (error || !data.session?.access_token || data.user.id !== actor.id) {
        throw new Error("Fresh pilot fixture password sign-in failed.");
      }
      const accessToken = data.session.access_token;
      const verified = await loginClient.auth.getUser(accessToken);
      if (verified.error || verified.data.user.id !== actor.id) {
        throw new Error("Fresh pilot fixture Auth actor verification failed.");
      }
      return { accessToken, client: ops.jwt(accessToken) };
    },
    async revoke(actorName) {
      const grantId = revokedGrantId(runId);
      const actorRowId = ids.actorRowIds[actorName];
      // A guarded read first: a lost lock or a changed record refuses before the journal is written.
      const [active] = ops.ownerQuery(grantActiveSql(grantId, actorRowId));
      if (active !== "t") throw new Error(`Fresh pilot fixture grant of "${actorName}" is not active, so it cannot be revoked.`);
      const at = journalTimestamp();
      revocations.push(recordUndo(journalHome, runtime.verification.systemIdentifier, {
        kind: "grant_revoked", runId, grantId, revokedBy: actorRowId, prior: null, changed: at,
      }));
      ops.owner(buildRevokeSql(grantId, actorRowId, at));
    },
    async cleanup() {
      const outcome = await cleanupRun(record, ops);
      // The revoked grant is gone, or kept with the run's history: its entry is done.
      for (const id of revocations.splice(0)) forgetUndo(journalHome, id);
      return outcome;
    },
  };
}
