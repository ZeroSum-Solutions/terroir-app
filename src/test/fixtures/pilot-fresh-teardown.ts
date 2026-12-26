// The teardown half of the fresh pilot fixture: the read-only record check, the
// cleanup of a recorded run and the rollback of a part-way setup. Every database
// change here goes through the guarded doors of ./pilot-fresh-guarded.
//
// One invariant governs cleanup: a run is removed only from a record that the
// verified database fully confirms (./pilot-fresh-record), and the first failure of
// any ownership-bearing step stops the cleanup. Nothing after it runs: a scope
// cleanup never follows a failed signup cleanup, and no Auth user is deleted while
// any of the run's rows remain.
import { isDeepStrictEqual } from "node:util";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  NAMES, fixtureEmail, freshId, provisioningIds, type Actor, type PilotFreshActorName, type ProvisioningIds,
} from "./pilot-fresh-env";
import {
  buildCleanupSql,
  buildSignupCleanupSql,
  retainedLedgerOutcome,
  signupRestaurantName,
  type FixtureSignup,
  type PilotFreshCleanupOutcome,
} from "./pilot-fresh-cleanup-sql";
import { guardedOps, signupRestaurantSql, type GuardedOps, type PilotFreshDeps } from "./pilot-fresh-guarded";
import { RECORD_MISMATCH_MARKER, buildRecordCheckSql, parseRunRecord, type PilotFreshRunRecord } from "./pilot-fresh-record";
import { sqlLiteral } from "./pilot-fresh-sql";

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A guard refusal the Auth client turned into a returned error is thrown, never read as a failed call. */
export function throwIfRefused(ops: GuardedOps): void {
  const refusal = ops.takeRefusal();
  if (refusal) throw refusal;
}

/** Signs one account in with its password and checks that Auth names it. */
export async function signInWithPassword(ops: GuardedOps, actor: Actor): Promise<{ client: SupabaseClient; accessToken: string }> {
  const login = ops.anon();
  const { data, error } = await login.auth.signInWithPassword({ email: actor.email, password: actor.password });
  throwIfRefused(ops);
  if (error || !data.session?.access_token || data.user.id !== actor.id) throw new Error("Fresh pilot fixture password sign-in failed.");
  const accessToken = data.session.access_token;
  const verified = await login.auth.getUser(accessToken);
  if (verified.error || verified.data.user.id !== actor.id) throw new Error("Fresh pilot fixture Auth actor verification failed.");
  return { accessToken, client: ops.jwt(accessToken) };
}

/**
 * Deletes users through the guarded admin client, each only after the owner
 * session confirms it is this run's, and confirms each is gone. Already absent
 * counts as done. Returns the users left, as `"name" (id)`.
 */
export async function deleteRunUsers(ops: GuardedOps, runId: string, users: [name: string, id: string][]): Promise<string[]> {
  if (users.length === 0) return [];
  return ops.withWitness(async () => {
    const left: string[] = [];
    for (const [name, id] of users) {
      const email = fixtureEmail(runId, name);
      const state = ops.userState(id, email);
      if (state === "absent") continue;
      if (state === "expected") {
        const result = await ops.admin().deleteUser(id).catch((error: unknown) => ({ error }));
        throwIfRefused(ops);
        if (!result.error && ops.userState(id, email) === "absent") continue;
      }
      left.push(`"${name}" (${id})`);
    }
    return left;
  });
}

function signupsOf(record: PilotFreshRunRecord, names: readonly PilotFreshActorName[]): FixtureSignup[] {
  return names.map((name) => ({
    userId: record.authUserIds[name],
    restaurantId: record.signupRestaurantIds[name],
    restaurantName: signupRestaurantName(record.runId, name),
  }));
}

/** A record mismatch is reported as a refusal that changed nothing. */
function refusalOf(error: unknown): Error {
  if (!message(error).includes(RECORD_MISMATCH_MARKER)) return error instanceof Error ? error : new Error(message(error));
  return new Error(`REFUSING: the run record does not match the verified database; nothing was changed. ${message(error)}`, { cause: error });
}

/**
 * Parses the whole record against the verified cluster and runs its ownership check
 * in a READ ONLY owner transaction. Changes nothing; throws on the first mismatch.
 */
function checkRecord(raw: unknown, ops: GuardedOps): PilotFreshRunRecord {
  const record = parseRunRecord(raw as PilotFreshRunRecord, ops.runtime.verification.systemIdentifier);
  try {
    ops.ownerQuery(buildRecordCheckSql(record));
  } catch (error) {
    throw refusalOf(error);
  }
  return record;
}

export async function cleanupRun(raw: PilotFreshRunRecord, ops: GuardedOps): Promise<PilotFreshCleanupOutcome> {
  const record = checkRecord(raw, ops);
  const check = buildRecordCheckSql(record);
  // Signup rows first, in their own transaction: they hang off the Auth users, not
  // the scope rows, so a retained ledger does not keep them. Any failure here stops
  // the cleanup; the Auth users stay, since their memberships scope a retry.
  try {
    ops.owner(`${check}\n\n${buildSignupCleanupSql(signupsOf(record, NAMES))}`);
  } catch (error) {
    const refusal = refusalOf(error);
    if (/^REFUSING/.test(refusal.message)) throw refusal;
    throw new Error(`Fresh pilot fixture cleanup stopped: this run's signup rows were not removed, so nothing else was changed: ${message(error)}`, { cause: error });
  }
  try {
    ops.owner(`${check}\n\n${buildCleanupSql(record.ids)}`);
  } catch (error) {
    const retained = retainedLedgerOutcome(error);
    if (retained === null) throw refusalOf(error);
    console.warn(`[pilot-fresh] cleanup retained rows: ${retained.detail}`);
    return retained;
  }
  const left = await deleteRunUsers(ops, record.runId, NAMES.map((name) => [name, record.authUserIds[name]]));
  if (left.length > 0) {
    throw new Error(`Fresh pilot fixture cleanup failed to delete Auth user(s) ${left.join(", ")}; details redacted.`);
  }
  return { kind: "removed" };
}

/**
 * Checks a persisted run record without changing anything: the full parse, then the
 * ownership check in a read-only transaction. `pnpm agent:viewer cleanup` runs this
 * before the journal is replayed or any row is removed.
 */
export async function checkPilotFreshRun(record: unknown, deps: PilotFreshDeps = {}): Promise<void> {
  checkRecord(record, guardedOps(deps));
}

/** Cleans up a run from its persisted record (the agent viewer command uses this). */
export async function cleanupPilotFreshRun(record: unknown, deps: PilotFreshDeps = {}): Promise<PilotFreshCleanupOutcome> {
  return cleanupRun(record as PilotFreshRunRecord, guardedOps(deps));
}

/**
 * After a part-way setup failure the provisioning transaction rolled back, so only
 * the Auth users created so far and their signup rows exist. Removes those and
 * returns what could not be removed; never instead of the setup failure.
 */
export async function rollbackSetup(ops: GuardedOps, runId: string, created: [PilotFreshActorName, Actor][], restaurants: Partial<Record<PilotFreshActorName, string>>): Promise<string[]> {
  const ours = created.filter(([name, actor]) => ops.userState(actor.id, fixtureEmail(runId, name)) === "expected");
  // A user Auth created that the verified database cannot see lives somewhere
  // else: it is never deleted through this API, only reported.
  const unseen = created.filter(([name]) => !ours.some(([own]) => own === name));
  if (unseen.length > 0) {
    return [`Auth user(s) ${unseen.map(([name, actor]) => `"${name}" (${actor.id})`).join(", ")} are not in the verified database and were not deleted`];
  }
  const signups = ours.flatMap(([name, actor]) => {
    const restaurantId = restaurants[name] ?? ops.signupRestaurant(actor.id, signupRestaurantName(runId, name));
    return restaurantId ? [{ userId: actor.id, restaurantId, restaurantName: signupRestaurantName(runId, name) }] : [];
  });
  if (signups.length > 0) {
    try {
      ops.owner(buildSignupCleanupSql(signups));
    } catch (error) {
      // Users stay when their signup rows could not be removed: their memberships
      // are what scopes a retry to this run.
      return [`signup rows were not removed (${message(error)})`];
    }
  }
  const left = await deleteRunUsers(ops, runId, created.map(([name, actor]) => [name, actor.id]));
  return left.length === 0 ? [] : [`Auth user(s) ${left.join(", ")} were not deleted`];
}

/** What a pending run record names: the run, its cluster and the ids it was going to provision. */
export type PendingRun = { runId: string; systemIdentifier: string; ids: ProvisioningIds };

const RUN_ID = /^[0-9a-z]{1,12}-[0-9a-f]{12}$/;

function refusePending(reason: string): never {
  throw new Error(`REFUSING: the pending fresh pilot run record ${reason}; nothing was changed.`);
}

/**
 * Finds what a pending run made, read-only in the owner session, by the run's
 * deterministic identities only: each Auth user by its email, each user's signup
 * restaurant by its name. Refuses another cluster, ids that are not this run's and
 * any identity that matches twice. With fewer than seven users the run's operating
 * group must be absent (the provisioning never committed). With all seven users the provisioning may have
 * committed, so it returns a whole run record; a signup restaurant that is gone (the
 * agent's, which provisioning strips) is named by an id of the run's block no row holds.
 */
function resolvePending(raw: PendingRun, ops: GuardedOps) {
  const runId = raw?.runId;
  if (typeof runId !== "string" || !RUN_ID.test(runId)) refusePending("has no run id");
  if (raw.systemIdentifier !== ops.runtime.verification.systemIdentifier) {
    refusePending(`was written against cluster ${String(raw.systemIdentifier)}, not the verified ${ops.runtime.verification.systemIdentifier}`);
  }
  if (!isDeepStrictEqual(raw.ids, provisioningIds(runId))) refusePending("names ids that are not this run's");
  const created: [PilotFreshActorName, Actor][] = [];
  const restaurants: Partial<Record<PilotFreshActorName, string>> = {};
  for (const name of NAMES) {
    const email = fixtureEmail(runId, name);
    const users = ops.ownerQuery(`SELECT u.id FROM auth.users u WHERE u.email = ${sqlLiteral(email)}`);
    if (users.length > 1) refusePending(`matches ${users.length} Auth users with the email of "${name}"`);
    if (users.length === 0) continue;
    created.push([name, { id: users[0], email, password: "" }]);
    const found = ops.ownerQuery(signupRestaurantSql(users[0], signupRestaurantName(runId, name)));
    if (found.length > 1) refusePending(`matches ${found.length} signup restaurants of "${name}"`);
    if (found.length === 1) restaurants[name] = found[0];
  }
  if (created.length < NAMES.length) {
    // Fewer users reads as a part-way setup only if the provisioning never committed:
    // its one transaction made the run's operating group, so that row must be absent.
    if (ops.ownerQuery(`SELECT 1 FROM public.operating_groups WHERE id = ${sqlLiteral(raw.ids.groupId)}::uuid`).length > 0) {
      refusePending(`has ${created.length} of ${NAMES.length} Auth users, but its provisioning committed (its operating group exists)`);
    }
    return { created, restaurants, record: null };
  }
  const record: PilotFreshRunRecord = {
    runId,
    systemIdentifier: raw.systemIdentifier,
    authUserIds: Object.fromEntries(created.map(([name, actor]) => [name, actor.id])) as Record<PilotFreshActorName, string>,
    signupRestaurantIds: Object.fromEntries(NAMES.map((name) => [name, restaurants[name] ?? freshId(runId, `gone-signup-${name}`)])) as Record<PilotFreshActorName, string>,
    ids: provisioningIds(runId),
  };
  return { created, restaurants, record };
}

/** Checks a pending run record without changing anything (`pnpm agent:viewer cleanup` runs it first). */
export async function checkPendingPilotFreshRun(raw: PendingRun, deps: PilotFreshDeps = {}): Promise<void> {
  const ops = guardedOps(deps);
  const { record } = resolvePending(raw, ops);
  if (record) checkRecord(record, ops);
}

/**
 * Removes exactly what a pending run record names, under the same ownership checks
 * as a complete one: with all seven users, as a whole run (./pilot-fresh-record
 * check first); with fewer, and the run's operating group absent, the provisioning
 * transaction never committed, so as a part-way setup (rollbackSetup).
 */
export async function cleanupPendingPilotFreshRun(raw: PendingRun, deps: PilotFreshDeps = {}): Promise<PilotFreshCleanupOutcome> {
  const ops = guardedOps(deps);
  const { created, restaurants, record } = resolvePending(raw, ops);
  if (record) return cleanupRun(record, ops);
  const problems = await rollbackSetup(ops, raw.runId, created, restaurants);
  if (problems.length > 0) throw new Error(`Fresh pilot fixture cleanup of pending run ${raw.runId} failed: ${problems.join("; ")}.`);
  return { kind: "removed" };
}
