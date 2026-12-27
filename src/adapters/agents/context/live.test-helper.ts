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
// grant flag, a place switched off, an extra business-wide grant, a reassigned
// account, a disabled actor, an archived business) is recorded in
// scripts/local/live-journal.mjs, with the fixture run, the prior and the changed
// value, BEFORE it is made and forgotten only after its restore ran, so the runner
// can put back exactly those rows if a worker is killed in between.
//
// ADMINISTRATIVE ACCESS: the shared fixture's administrative client is used
// only inside createPilotFreshFixture() and cleanup(), to provision and delete
// the synthetic Auth users. Owner SQL is used only to arrange and undo
// synthetic rows. Every context below is resolved with an ordinary signed-in
// client, exactly as a route would: no administrative client is ever passed to
// resolveAgentContext or to an entity lookup.
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { SupabaseClient } from "@supabase/supabase-js";
import { onTestFinished } from "vitest";

import type { AgentContext } from "@/domains/agents/context";
import type { PilotFreshActorName, PilotFreshFixture } from "@/test/fixtures/pilot-fresh";
import {
  freshId, liveRunRequested, loadFreshRuntimeEnv, ownerTargetFor, type VerifiedRuntime,
} from "@/test/fixtures/pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral, startOwnerHold } from "@/test/fixtures/pilot-fresh-sql";

import { forgetUndo, journalDirFor, recordUndo, undoStatement } from "../../../../scripts/local/live-journal.mjs";
import { journalTimestamp } from "../../../../scripts/local/live-journal-plan.mjs";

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
 * Takes the row lock a stock command takes on the venue (and nothing else) and keeps it for `seconds`, then lets go.
 * The returned promise ends when the lock is released. It writes nothing, so it needs no journal entry.
 */
export function holdVenueRow(venueId: string, seconds: number, tag: string): Promise<void> {
  if (!/^[a-z0-9_]{8,64}$/.test(tag) || !Number.isInteger(seconds) || seconds < 1 || seconds > 30) throw new Error("unsupported hold");
  return startOwnerHold(ownerTargetFor(runtime()),
    `select 1 from public.venues where id = ${sqlLiteral(venueId)} for no key update;\nselect pg_sleep(${seconds}) /* ${tag} */;`);
}

/** True once the hold with this tag has the lock and is sleeping on it. */
export function venueHoldIsOn(tag: string): boolean {
  return ownerQuery(`select count(*) from pg_stat_activity where wait_event = 'PgSleep' and pid <> pg_backend_pid()
    and query like ${sqlLiteral(`%/* ${tag} */%`)}`)[0] === "1";
}

/** The restore registered for each journal entry this worker has not undone yet. */
const pendingRestores = new Map<string, () => void>();

/**
 * Records `entry` in the undo journal, makes the change, and registers the
 * restore to run when the test finishes (or earlier, through the returned
 * function); the entry is forgotten only after the restore ran. The restore is
 * the journal's own undo statement for the entry, so every live run exercises
 * the SQL a replay would apply. The record, the change and the restore each
 * re-check the verified target.
 */
function journaled(fixture: PilotFreshFixture, entry: Record<string, unknown>, change: string): () => void {
  const target = ownerTargetFor(runtime());
  const home = process.env.HOME ?? "";
  const full = { ...entry, runId: fixture.runId };
  // The same change again returns the first entry's id (live-journal.mjs); it keeps the
  // first restore, so the entry is undone and forgotten once, not read after it is gone.
  const id = recordUndo(home, target.systemIdentifier, full);
  const pending = pendingRestores.get(id);
  if (pending) {
    ownerSql(change);
    return pending;
  }
  const restore = () => {
    if (pendingRestores.get(id) !== restore) return;
    // The journal's own conditional undo: the stored entry, with its sequence and cluster.
    ownerSql(undoStatement(storedEntry(home, id)));
    forgetUndo(home, id);
    pendingRestores.delete(id);
  };
  pendingRestores.set(id, restore);
  onTestFinished(restore);
  ownerSql(change);
  return restore;
}

/** The entry as the journal stored it (with its version, sequence and cluster). */
function storedEntry(home: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(journalDirFor(home), `${id}.json`), "utf8")) as Record<string, unknown>;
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

const RAISABLE = new Set(["can_service", "can_count", "can_manage_places", "can_place_sealed"]);

/**
 * Turns capability flags on for the actor's venue grant at this venue and puts
 * the prior values back when the test finishes, pass or fail. If the worker is
 * killed first, `pnpm verify:phase` restores the journaled prior values.
 */
export function raiseGrantFlags(
  fixture: PilotFreshFixture, name: PilotFreshActorName, venueId: string, flags: ("can_service" | "can_count" | "can_manage_places" | "can_place_sealed")[],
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
    fixture,
    { kind: "grant_flags", grantId, prior, changed: Object.fromEntries(flags.map((flag) => [flag, true])) },
    `update public.scope_grants set ${flags.map((flag) => `${flag} = true`).join(", ")} where id = ${grant};`,
  );
}

/**
 * Inserts an active business-wide grant inside the fixture's id block and
 * revokes it when the test finishes, pass or fail: a ledger fixture's cleanup
 * keeps its rows, so the grant would otherwise stay active. Returns its id.
 */
export function insertBusinessGrant(fixture: PilotFreshFixture, input: {
  actor: PilotFreshActorName; businessId: string; role: "owner" | "staff";
  viewCost?: boolean; canCount?: boolean; canReceive?: boolean; canService?: boolean; grantedBy: PilotFreshActorName;
}): string {
  const id = freshId(fixture.runId, `business-grant-${randomUUID()}`);
  const grantedBy = actorIdOf(fixture, input.grantedBy);
  // The exact time the grant is granted at; the undo revokes it at that same time.
  const at = journalTimestamp();
  journaled(
    fixture,
    { kind: "business_grant", grantId: id, revokedBy: grantedBy, prior: at, changed: null },
    `insert into public.scope_grants (
      id, actor_id, tenant_id, tenant_kind, scope_kind, venue_id, role_label,
      can_view_catalog, view_cost, can_count, can_receive, can_service, granted_by_actor_id, granted_at
    ) values (
      ${sqlLiteral(id)}, ${sqlLiteral(actorIdOf(fixture, input.actor))}, ${sqlLiteral(input.businessId)},
      'business', 'business_all', null, ${sqlLiteral(input.role)},
      true, ${input.viewCost ? "true" : "false"}, ${input.canCount ? "true" : "false"},
      ${input.canReceive ? "true" : "false"}, ${input.canService ? "true" : "false"},
      ${sqlLiteral(grantedBy)}, ${sqlLiteral(at)}::timestamptz
    );`,
  );
  return id;
}

/** Switches a place off until the returned restore runs or the test finishes, pass or fail. */
export function switchPlaceOff(fixture: PilotFreshFixture, rawPlaceId: string): () => void {
  const placeId = rawPlaceId.toLowerCase();
  const place = sqlLiteral(placeId);
  const [row] = ownerQuery(`select active::text || ' ' || tenant_id::text from public.custody_locations where id = ${place}`);
  const [prior, tenantId] = (row ?? "").split(" ");
  if (prior !== "true" && prior !== "false") throw new Error("could not read whether the place is active");
  // The database makes place ids; the journal binds the place to its fixture business.
  const scoped = `id = ${place} and tenant_id = ${sqlLiteral(tenantId)}`;
  return journaled(
    fixture,
    { kind: "place_active", placeId, tenantId, prior: prior === "true", changed: false },
    `update public.custody_locations set active = false where ${scoped};`,
  );
}

/**
 * Moves `to`'s ledger actor onto `from`'s account (auth_user_id is UNIQUE, so `from`'s
 * actor lets go of it first) until the returned restore runs or the test finishes.
 * One journal entry covers both rows; its undo is null, set, set in one transaction.
 */
export function moveAccount(
  fixture: PilotFreshFixture, input: { account: PilotFreshActorName; toActorOf: PilotFreshActorName },
): () => void {
  const from = actorIdOf(fixture, input.account);
  const to = actorIdOf(fixture, input.toActorOf);
  const prior = { from: fixture.actors[input.account].id, to: fixture.actors[input.toActorOf].id };
  return journaled(
    fixture,
    { kind: "actor_swap", from, to, prior, changed: { from: null, to: prior.from } },
    `update public.actors set auth_user_id = null where id = ${sqlLiteral(from)};
     update public.actors set auth_user_id = ${sqlLiteral(prior.from)} where id = ${sqlLiteral(to)};`,
  );
}

/** Disables the actor until the returned restore runs or the test finishes. */
export function disableActor(fixture: PilotFreshFixture, name: PilotFreshActorName): () => void {
  const actorId = actorIdOf(fixture, name);
  const [state] = ownerQuery(`select disabled_at is null from public.actors where id = ${sqlLiteral(actorId)}`);
  if (state !== "t") throw new Error(`${name} is already disabled`);
  const at = journalTimestamp();
  return journaled(
    fixture,
    { kind: "actor_disabled", actorId, prior: null, changed: at },
    `update public.actors set disabled_at = ${sqlLiteral(at)}::timestamptz
     where id = ${sqlLiteral(actorId)} and disabled_at is null;`,
  );
}

/** Archives one of the run's businesses until the returned restore runs or the test finishes. */
export function archiveBusiness(fixture: PilotFreshFixture, tenantId: string): () => void {
  const [state] = ownerQuery(`select archived_at is null from public.tenants where id = ${sqlLiteral(tenantId)}`);
  if (state !== "t") throw new Error("the business is already archived");
  const at = journalTimestamp();
  return journaled(
    fixture,
    { kind: "tenant_archived", tenantId, prior: null, changed: at },
    `update public.tenants set archived_at = ${sqlLiteral(at)}::timestamptz
     where id = ${sqlLiteral(tenantId)} and archived_at is null;`,
  );
}

/**
 * Revokes one of the run's active grants, journaled like every other change. 0152 makes
 * a revocation permanent, so the step at the end of the test only confirms the grant
 * still holds this exact revocation (a replay counts it as kept) and drops the entry.
 */
export function revokeGrant(fixture: PilotFreshFixture, grantId: string, by: PilotFreshActorName): void {
  const revokedBy = actorIdOf(fixture, by);
  const grant = sqlLiteral(grantId);
  const [state] = ownerQuery(`select revoked_at is null from public.scope_grants where id = ${grant}`);
  if (state !== "t") throw new Error("the grant is not active");
  const at = journalTimestamp();
  journaled(
    fixture,
    { kind: "grant_revoked", grantId, revokedBy, prior: null, changed: at },
    `update public.scope_grants set revoked_at = ${sqlLiteral(at)}::timestamptz, revoked_by_actor_id = ${sqlLiteral(revokedBy)}
     where id = ${grant} and revoked_at is null;`,
  );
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
