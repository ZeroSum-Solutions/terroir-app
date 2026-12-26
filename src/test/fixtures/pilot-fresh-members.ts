// Three people for the tests of the consumer lanes: accounts that signed up for themselves, with no restaurant.
//
// They are made as the app's server makes them (supabase/migrations/0198_member_accounts.sql): each id is announced first,
// then Auth makes the account under that id, with the member mark. Every write goes through the two doors of
// ./pilot-fresh-guarded, as in ./pilot-fresh.
//
// Nobody has joined yet. `join` joins one of them through the real `join_terroir`, with that person's own token. What it
// writes is there for good: 0199 lets no role change or delete an age confirmation or a consent. So `cleanup` removes
// everybody who has not joined, keeps whoever has, and says so. Those rows stop the down files of the member migrations
// on the local stack until `pnpm db:bootstrap --recreate`. The SQL suites pass beside them (scripts/db/sql-suites.mjs).

import { randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { AGE_RULE, MEMBER_CONSENT, MEMBER_MARK, memberAnswerSchema, type MyProfile } from "../../domains/pilot/people/port";

import type { PilotFreshCleanupOutcome } from "./pilot-fresh-cleanup-sql";
import { fixtureEmail, newPassword, newRunId, type Actor } from "./pilot-fresh-env";
import { guardedOps, type GuardedOps, type PilotFreshDeps } from "./pilot-fresh-guarded";
import { sqlLiteral } from "./pilot-fresh-sql";
import { deleteRunUsers, message, signInWithPassword, throwIfRefused } from "./pilot-fresh-teardown";

export const MEMBER_NAMES = ["m1", "m2", "m3"] as const;
export type MemberName = (typeof MEMBER_NAMES)[number];

export type PilotMembers = {
  runId: string;
  accounts: Record<MemberName, Actor>;
  createJwtClient(name: MemberName): Promise<{ client: SupabaseClient; accessToken: string }>;
  /** Joins with a handle of this run's own. Joining again answers the same profile. */
  join(name: MemberName): Promise<{ tenantId: string; profile: MyProfile }>;
  /** Waits for joins that have begun and refuses new ones. `retained` once somebody joined. It can run again after a failure. */
  cleanup(): Promise<PilotFreshCleanupOutcome>;
};

const idList = (accounts: Actor[]) => accounts.map(({ id }) => `${sqlLiteral(id)}::uuid`).join(", ");

async function removeMembers(ops: GuardedOps, runId: string, accounts: Record<MemberName, Actor>): Promise<PilotFreshCleanupOutcome> {
  // A join whose answer never came may still be running in the database. It holds this lock (0199, lock_account).
  ops.owner(`DO $settle$ BEGIN PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('pilot_setup:' || id::text, 175)) FROM unnest(ARRAY[${idList(Object.values(accounts))}]) id; END $settle$;`);
  // Only joining gives a member account a row in actors, and all that anybody writes hangs off that row.
  const kept = new Set(ops.ownerQuery(`SELECT a.auth_user_id FROM public.actors a WHERE a.auth_user_id IN (${idList(Object.values(accounts))})`));
  const gone = MEMBER_NAMES.filter((name) => !kept.has(accounts[name].id));
  // With no account made yet, Auth isn't asked, so a refused Auth can't keep the announcements here.
  const made = gone.filter((name) => ops.userState(accounts[name].id, accounts[name].email) !== "absent");
  const left = await deleteRunUsers(ops, runId, made.map((name) => [name, accounts[name].id]));
  // An announcement goes after its account: without it, an account that is still there would count as a restaurant's.
  if (gone.length > 0) ops.owner(`DELETE FROM member_internal.accounts a WHERE a.account_id IN (${idList(gone.map((name) => accounts[name]))})
  AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.account_id);`);
  if (left.length > 0) throw new Error(`Member fixture cleanup of run ${runId} failed to delete ${left.join(", ")}: each account and its announcement remain; details redacted.`);
  if (kept.size === 0) return { kind: "removed" };
  const detail = `FRESH_MEMBERS_RETAINED: ${MEMBER_NAMES.filter((name) => kept.has(accounts[name].id)).join(", ")} of run ${runId} joined; age and consent rows are immutable for every role`;
  console.warn(`[pilot-fresh] cleanup retained rows: ${detail}`);
  return { kind: "retained", detail };
}

export async function createPilotMembers(deps: Omit<PilotFreshDeps, "onPlanned" | "beforeProvisioning"> = {}): Promise<PilotMembers> {
  const ops = guardedOps(deps);
  const runId = newRunId();
  const accounts = Object.fromEntries(MEMBER_NAMES.map((name): [MemberName, Actor] =>
    [name, { id: randomUUID(), email: fixtureEmail(runId, name), password: newPassword() }])) as Record<MemberName, Actor>;
  const joins: Promise<unknown>[] = [];
  let closed = false;
  const cleanup = async () => {
    closed = true;
    await Promise.allSettled(joins);
    return removeMembers(ops, runId, accounts);
  };
  try {
    ops.owner(`DO $announce$ BEGIN PERFORM public.open_member_signup(id) FROM unnest(ARRAY[${idList(Object.values(accounts))}]) id; END $announce$;`);
    await ops.withWitness(async () => {
      for (const name of MEMBER_NAMES) {
        const { id, email, password } = accounts[name];
        const { data, error } = await ops.admin().createUser({ id, email, password, email_confirm: true, app_metadata: { [MEMBER_MARK]: true } });
        throwIfRefused(ops);
        if (error || data.user?.id !== id) throw new Error("Member fixture Auth creation failed; details redacted.");
        if (ops.userState(id, email) !== "expected") {
          throw new Error(`REFUSING: Auth reported member "${name}" (${id}) created, but the verified database does not hold it with this run's email.`);
        }
      }
    });
  } catch (error) {
    await cleanup().catch((problem: unknown) => {
      const names = MEMBER_NAMES.map((name) => `"${name}" (${accounts[name].id})`).join(", ");
      throw new Error(`${message(error)} Cleanup after the failed setup also failed: ${message(problem)} Of run ${runId}, the account or the announcement of ${names} may remain.`, { cause: error });
    });
    throw error;
  }

  const createJwtClient = (name: MemberName) => signInWithPassword(ops, accounts[name]);
  const joinAs = async (name: MemberName) => {
    const { client } = await createJwtClient(name);
    const { data, error } = await client.rpc("join_terroir", {
      p_operation_key: randomUUID(), p_handle: `${name}_${runId.split("-")[1]}`, p_display_name: `Example ${name}`,
      p_old_enough: true, p_age_version: AGE_RULE.version, p_country: "US", p_agreed: true, p_consent_version: MEMBER_CONSENT.version,
    });
    throwIfRefused(ops);
    if (error) throw new Error(`Member "${name}" could not join: ${error.message}`);
    const answer = memberAnswerSchema.parse(data);
    if (answer.kind !== "join") throw new Error(`Joining answered "${answer.kind}".`);
    return { tenantId: answer.tenantId, profile: answer.profile };
  };
  return {
    runId,
    accounts,
    createJwtClient,
    async join(name) {
      if (closed) throw new Error(`Member "${name}" can't join: the clean-up of run ${runId} has begun.`);
      const joining = joinAs(name);
      joins.push(joining);
      return joining;
    },
    cleanup,
  };
}
