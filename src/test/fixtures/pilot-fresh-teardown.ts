// The teardown half of the fresh pilot fixture: the read-only record check, the
// cleanup of a recorded run and the rollback of a part-way setup. Every database
// change here goes through the guarded doors of ./pilot-fresh-guarded.
//
// One invariant governs cleanup: a run is removed only from a record that the
// verified database fully confirms (./pilot-fresh-record), and the first failure of
// any ownership-bearing step stops the cleanup. Nothing after it runs: a scope
// cleanup never follows a failed signup cleanup, and no Auth user is deleted while
// any of the run's rows remain.
import { NAMES, fixtureEmail, type Actor, type PilotFreshActorName } from "./pilot-fresh-env";
import {
  buildCleanupSql,
  buildSignupCleanupSql,
  retainedLedgerOutcome,
  signupRestaurantName,
  type FixtureSignup,
  type PilotFreshCleanupOutcome,
} from "./pilot-fresh-cleanup-sql";
import { guardedOps, type GuardedOps, type PilotFreshDeps } from "./pilot-fresh-guarded";
import { RECORD_MISMATCH_MARKER, buildRecordCheckSql, parseRunRecord, type PilotFreshRunRecord } from "./pilot-fresh-record";

export const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A guard refusal the Auth client turned into a returned error is thrown, never read as a failed call. */
export function throwIfRefused(ops: GuardedOps): void {
  const refusal = ops.takeRefusal();
  if (refusal) throw refusal;
}

/**
 * Deletes users through the guarded admin client, each only after the owner
 * session confirms it is this run's, and confirms each is gone. Already absent
 * counts as done. Returns the users left, as `"name" (id)`.
 */
async function deleteRunUsers(ops: GuardedOps, runId: string, users: [PilotFreshActorName, string][]): Promise<string[]> {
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
