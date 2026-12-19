// Shared plumbing for the agent context live suites. Test-only.
//
// ENVIRONMENT: these suites run only through `pnpm verify:phase <suite>`. The
// runner takes the host-wide stack lock, checks the candidate status, the
// project's containers and their one 127.0.0.1 binding each, the migration
// history and the cluster behind the database URL, replays the undo journal of
// an interrupted run, and only then hands over RUN_PILOT_FRESH_LIVE_TESTS=1, the
// FRESH_CANDIDATE_* variables and a verification marker
// (scripts/local/live-verification.mjs). `runLive` below throws at load when live
// variables arrive without a marker that matches the runner's record, so such a
// run fails instead of writing. Every owner statement below re-checks that record
// against the one this file first read and runs behind an in-transaction check of
// the verified cluster id.
//
// UNDO JOURNAL: a change a test makes on purpose and restores itself (a raised
// grant flag, a place switched off, an extra business-wide grant) is recorded
// in scripts/local/live-journal.mjs BEFORE it is made and forgotten only after
// its restore ran, so the runner can put back exactly those rows if a worker is
// killed in between.
//
// ADMINISTRATIVE ACCESS: the shared fixture's administrative client is used
// only inside createPilotFreshFixture() and cleanup(), to provision and delete
// the synthetic Auth users. Owner SQL is used only to arrange and undo
// synthetic rows. Every context below is resolved with an ordinary signed-in
// client, exactly as a route would: no administrative client is ever passed to
// resolveAgentContext or to an entity lookup.
import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { onTestFinished } from "vitest";

import type { AgentContext } from "@/domains/agents/context";
import type { PilotFreshActorName, PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import {
  freshId, liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor, type VerifiedRuntime,
} from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "@/test/fixtures/pilot-fresh-sql";

import { forgetUndo, recordUndo } from "../../../../scripts/local/live-journal.mjs";

import { resolveAgentContext, type AgentContextResolution } from "./resolve";

/** False for an ordinary run; throws for live variables the runner did not verify. */
export const runLive = liveRunRequested();

// The runner's record as this file first read it; every later statement compares.
let firstRuntime: VerifiedRuntime | undefined;
function runtime(): VerifiedRuntime {
  firstRuntime ??= loadFreshRuntimeEnv();
  return firstRuntime;
}

export function ownerSql(sql: string): void {
  runOwnerSql(ownerTargetFor(runtime()), sql);
}

export function ownerQuery(sql: string): string[] {
  return runOwnerQuery(ownerTargetFor(runtime()), sql);
}

/**
 * Records `entry` in the undo journal, makes the change, and registers the
 * restore to run when the test finishes (or earlier, through the returned
 * function); the entry is forgotten only after the restore ran. The record and
 * the change both re-check the verified target.
 */
function journaled(entry: Record<string, unknown>, change: string, restoreSql: string): () => void {
  const target = ownerTargetFor(runtime());
  const home = process.env.HOME ?? "";
  const id = recordUndo(home, target.systemIdentifier, entry);
  let restored = false;
  const restore = () => {
    if (restored) return;
    ownerSql(restoreSql);
    forgetUndo(home, id);
    restored = true;
  };
  onTestFinished(restore);
  ownerSql(change);
  return restore;
}

/** The ledger actor id (public.actors.id) currently bound to an Auth user. */
export function actorIdOf(fixture: PilotFreshFixture, name: PilotFreshActorName): string {
  const [id] = ownerQuery(`select id from public.actors where auth_user_id = ${sqlLiteral(fixture.actors[name].id)}`);
  if (!id) throw new Error(`no actor row for ${name}`);
  return id;
}

/** The actor's one active venue grant id at this venue. */
export function venueGrantIdOf(fixture: PilotFreshFixture, name: PilotFreshActorName, venueId: string): string {
  const [id] = ownerQuery(`select id from public.scope_grants where actor_id = ${sqlLiteral(actorIdOf(fixture, name))}
    and scope_kind = 'venue' and venue_id = ${sqlLiteral(venueId)} and revoked_at is null`);
  if (!id) throw new Error(`no venue grant for ${name}`);
  return id;
}

const RAISABLE = new Set(["can_service", "can_count"]);

/**
 * Turns capability flags on for the actor's venue grant at this venue and puts
 * the prior values back when the test finishes, pass or fail. If the worker is
 * killed first, `pnpm verify:phase` restores the journaled prior values.
 */
export function raiseGrantFlags(
  fixture: PilotFreshFixture, name: PilotFreshActorName, venueId: string, flags: ("can_service" | "can_count")[],
): void {
  if (flags.length === 0 || flags.some((flag) => !RAISABLE.has(flag))) throw new Error("unsupported grant flag");
  const grantId = venueGrantIdOf(fixture, name, venueId);
  const grant = sqlLiteral(grantId);
  const [current] = ownerQuery(`select ${flags.map((flag) => `${flag}::text`).join(" || '|' || ")}
    from public.scope_grants where id = ${grant}`);
  const values = (current ?? "").split("|");
  if (values.length !== flags.length || values.some((value) => value !== "true" && value !== "false")) {
    throw new Error(`could not read the prior grant flags for ${name}`);
  }
  const prior = Object.fromEntries(flags.map((flag, at) => [flag, values[at] === "true"]));
  journaled(
    { kind: "grant_flags", grantId, prior },
    `update public.scope_grants set ${flags.map((flag) => `${flag} = true`).join(", ")} where id = ${grant};`,
    `update public.scope_grants set ${flags.map((flag, at) => `${flag} = ${values[at]}`).join(", ")} where id = ${grant};`,
  );
}

/**
 * Inserts an active business-wide grant inside the fixture's id block and
 * revokes it when the test finishes, pass or fail: a ledger fixture's cleanup
 * keeps its rows, so the grant would otherwise stay active. Returns its id.
 */
export function insertBusinessGrant(fixture: PilotFreshFixture, input: {
  actor: PilotFreshActorName; businessId: string; role: "owner" | "staff";
  viewCost?: boolean; canCount?: boolean; grantedBy: PilotFreshActorName;
}): string {
  const id = freshId(fixture.runId, `business-grant-${randomUUID()}`);
  const grantedBy = actorIdOf(fixture, input.grantedBy);
  journaled(
    { kind: "business_grant", grantId: id, revokedBy: grantedBy },
    `insert into public.scope_grants (
      id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
      can_view_catalog, view_cost, can_count, granted_by_actor_id
    ) values (
      ${sqlLiteral(id)}, ${sqlLiteral(actorIdOf(fixture, input.actor))}, ${sqlLiteral(input.businessId)},
      'business', 'business_all', null, ${sqlLiteral(input.role)},
      true, ${input.viewCost ? "true" : "false"}, ${input.canCount ? "true" : "false"},
      ${sqlLiteral(grantedBy)}
    );`,
    `update public.scope_grants set revoked_at = now(), revoked_by_actor_id = ${sqlLiteral(grantedBy)}
      where id = ${sqlLiteral(id)} and revoked_at is null;`,
  );
  return id;
}

/** Switches a place off until the returned restore runs or the test finishes, pass or fail. */
export function switchPlaceOff(placeId: string): () => void {
  const place = sqlLiteral(placeId);
  const [row] = ownerQuery(`select active::text || ' ' || tenant_id::text from public.custody_locations where id = ${place}`);
  const [prior, tenantId] = (row ?? "").split(" ");
  if (prior !== "true" && prior !== "false") throw new Error("could not read whether the place is active");
  // The database makes place ids; the journal binds the place to its fixture business.
  const scoped = `id = ${place} and tenant_id = ${sqlLiteral(tenantId)}`;
  return journaled(
    { kind: "place_active", placeId, tenantId, prior: prior === "true" },
    `update public.custody_locations set active = false where ${scoped};`,
    `update public.custody_locations set active = ${prior} where ${scoped};`,
  );
}

export function revokeGrant(fixture: PilotFreshFixture, grantId: string, by: PilotFreshActorName): void {
  ownerSql(`update public.scope_grants set revoked_at = now(), revoked_by_actor_id = ${sqlLiteral(actorIdOf(fixture, by))}
    where id = ${sqlLiteral(grantId)} and revoked_at is null;`);
}

/**
 * A client signed in the way a route's server client is: it holds a session,
 * so `auth.getUser()` works and PostgREST reads run as this user under RLS.
 */
export async function signIn(fixture: PilotFreshFixture, name: PilotFreshActorName): Promise<SupabaseClient> {
  const client = fixture.createAnonymousClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: fixture.actors[name].email,
    password: fixture.actors[name].password,
  });
  if (error || data.user?.id !== fixture.actors[name].id) throw new Error(`sign-in failed for ${name}`);
  return client;
}

export async function resolveAs(
  client: SupabaseClient,
  businessId: string,
  venueId: string,
  hint: unknown = { route: "/pilot" },
): Promise<AgentContextResolution> {
  const request = new Request(`http://localhost/api/pilot/agent?businessId=${businessId}&venueId=${venueId}`);
  return resolveAgentContext(request, client, hint);
}

export function contextOf(resolution: AgentContextResolution): AgentContext {
  if (resolution.kind !== "resolved") throw new Error(`expected a context, got HTTP ${resolution.response.status}`);
  return resolution.context;
}

export function statusOf(resolution: AgentContextResolution): number | "resolved" {
  return resolution.kind === "resolved" ? "resolved" : resolution.response.status;
}

/**
 * Runs `body` on a second fixture that is allowed to commit ledger rows, then
 * cleans it up. A body failure is always the error reported: cleanup can never
 * mask it. Without a failure, the cleanup outcome must match what the body
 * committed (`retained` once any ledger row exists, `removed` otherwise).
 *
 * What a retained run keeps ON PURPOSE: the stock ledger's history triggers
 * (0153) keep ledger rows for every role, so once a receipt commits, cleanup
 * removes nothing and the run's synthetic Auth users, tenants, venues, grants,
 * catalog rows, receipts, lots, bottles and places stay in the local stack
 * under that run's own ids (the f153a000 block, a fresh runId each run). No
 * later run reads them. What it must NOT keep is a state the suite switched
 * for a check: a place switched off, a raised grant flag or an extra
 * business-wide grant. Those are restored in `onTestFinished`, and replayed
 * from the undo journal by `pnpm verify:phase` if a killed worker skipped that.
 */
export async function withLedgerFixture(
  create: () => Promise<PilotFreshFixture>,
  body: (seeded: PilotFreshFixture, markCommitted: () => void) => Promise<void>,
): Promise<void> {
  const seeded = await create();
  let committed = false;
  let failure: unknown;
  try {
    await body(seeded, () => { committed = true; });
  } catch (error) {
    failure = error;
  }
  let outcome: string;
  try {
    outcome = (await seeded.cleanup()).kind;
  } catch (error) {
    if (failure !== undefined) throw failure;
    throw error;
  }
  if (failure !== undefined) throw failure;
  const expected = committed ? "retained" : "removed";
  if (outcome !== expected) throw new Error(`ledger fixture cleanup: expected ${expected}, got ${outcome}`);
}
