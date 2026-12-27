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
import { message, signInWithPassword, throwIfRefused } from "./pilot-fresh-teardown";

export const MEMBER_NAMES = ["m1", "m2", "m3"] as const;
export type MemberName = (typeof MEMBER_NAMES)[number];

export type PilotMembers = {
  runId: string;
  accounts: Record<MemberName, Actor>;
  createJwtClient(name: MemberName): Promise<{ client: SupabaseClient; accessToken: string }>;
  /** Joins with a handle of this run's own. Joining again answers the same profile. */
  join(name: MemberName): Promise<{ tenantId: string; profile: MyProfile }>;
  /** `retained` once somebody joined. Also when a test deleted an account itself. It can run again after a failure. */
  cleanup(): Promise<PilotFreshCleanupOutcome>;
};

const idList = (accounts: Actor[]) => accounts.map(({ id }) => `${sqlLiteral(id)}::uuid`).join(", ");

/** `made`: accounts that Auth made. `gone`: those of them that somebody else deleted. `joined`: whoever a clean-up saw. */
type Run = { ops: GuardedOps; runId: string; accounts: Record<MemberName, Actor> } & Record<"made" | "gone" | "joined", Set<MemberName>>;

function removeMembers({ ops, runId, accounts, made, gone, joined }: Run): PilotFreshCleanupOutcome {
  const all = Object.values(accounts), ids = idList(all), emails = all.map(({ email }) => sqlLiteral(email)).join(", ");
  // Deleting an account unlinks its row in actors (0152), so the queries below can't tell whether that person had joined.
  // It leaves the announcement, which this clean-up removes together with the account. A deletion at this same moment is missed.
  const orphans = ops.ownerQuery(`SELECT a.account_id FROM member_internal.accounts a WHERE a.account_id IN (${ids}) AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.account_id)`);
  for (const name of made) if (orphans.includes(accounts[name].id)) gone.add(name);
  // One transaction, so nobody can join between the look and the delete, whoever sent the join: this fixture, a test's own
  // client or the app. Joining gives an account its row in actors, and that row needs the account. So a join either came
  // first and is waited for here, or finds no account and fails. An account with a restaurant had no announcement when Auth
  // made it: it stays, and the last look names it.
  ops.owner(`SELECT 1 FROM auth.users u WHERE u.id IN (${ids}) FOR UPDATE;
DELETE FROM auth.users u WHERE (u.id, u.email) IN (${all.map(({ id, email }) => `(${sqlLiteral(id)}::uuid, ${sqlLiteral(email)})`).join(", ")})
  AND NOT EXISTS (SELECT 1 FROM public.actors a WHERE a.auth_user_id = u.id)
  AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = u.id);
DELETE FROM member_internal.accounts a WHERE a.account_id IN (${ids})
  AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.account_id);`);
  // The last look. Auth may have finished an account late, or made one under an id of its own, which the sign-up trigger
  // then gave a restaurant (0198). It sees what is committed by now.
  const rows = ops.ownerQuery(`SELECT 'actor', a.auth_user_id FROM public.actors a WHERE a.auth_user_id IN (${ids})
UNION ALL SELECT 'account', u.id FROM auth.users u WHERE u.id IN (${ids}) OR u.email IN (${emails})
UNION ALL SELECT 'restaurant', m.restaurant_id FROM public.memberships m JOIN auth.users u ON u.id = m.user_id WHERE u.id IN (${ids}) OR u.email IN (${emails})
UNION ALL SELECT 'announcement', a.account_id FROM member_internal.accounts a WHERE a.account_id IN (${ids})`).map((row) => row.split("|"));
  const actors = rows.filter(([kind]) => kind === "actor").map(([, id]) => id);
  for (const name of MEMBER_NAMES) if (actors.includes(accounts[name].id)) joined.add(name);
  const left = rows.filter(([, id]) => !actors.includes(id)).map((row) => row.join(" "));
  const kept = MEMBER_NAMES.flatMap((name) => joined.has(name) ? [`${name} joined`]
    : gone.has(name) ? [`${name}, whose account was already gone, may have joined`] : []).join("; ");
  if (left.length > 0) throw new Error(`It left ${left.join(", ")}.${kept && ` And ${kept}.`}`);
  if (!kept) return { kind: "removed" };
  const detail = `FRESH_MEMBERS_RETAINED: of run ${runId}, ${kept}; age and consent rows are immutable for every role`;
  console.warn(`[pilot-fresh] cleanup retained rows: ${detail}`);
  return { kind: "retained", detail };
}

export async function createPilotMembers(deps: Omit<PilotFreshDeps, "onPlanned" | "beforeProvisioning"> = {}): Promise<PilotMembers> {
  const ops = guardedOps(deps);
  const runId = newRunId();
  const accounts = Object.fromEntries(MEMBER_NAMES.map((name): [MemberName, Actor] =>
    [name, { id: randomUUID(), email: fixtureEmail(runId, name), password: newPassword() }])) as Record<MemberName, Actor>;
  const run: Run = { ops, runId, accounts, made: new Set(), gone: new Set(), joined: new Set() };
  // A join of this fixture's own signs in under a witness of its own first, which the clean-up can't see. So the clean-up
  // waits for a join that has begun, and none begins after it.
  const joins: Promise<unknown>[] = [];
  let closed = false;
  const cleanup = async () => {
    closed = true;
    await Promise.allSettled(joins);
    try {
      return removeMembers(run);
    } catch (error) {
      const names = MEMBER_NAMES.map((name) => `"${name}" (${accounts[name].id})`).join(", ");
      throw new Error(`Member fixture cleanup of run ${runId} did not finish for ${names}. ${message(error)}`, { cause: error });
    }
  };
  try {
    ops.owner(`DO $announce$ BEGIN PERFORM public.open_member_signup(id) FROM unnest(ARRAY[${idList(Object.values(accounts))}]) id; END $announce$;`);
    await ops.withWitness(async () => {
      for (const name of MEMBER_NAMES) {
        const { id, email, password } = accounts[name];
        const { data, error } = await ops.admin().createUser({ id, email, password, email_confirm: true, app_metadata: { [MEMBER_MARK]: true } });
        throwIfRefused(ops);
        if (error || !data.user) throw new Error(`Member fixture Auth creation failed for "${name}" (${id}) of run ${runId}; details redacted. If Auth finishes it late, the account stays.`);
        if (data.user.id !== id) throw new Error(`REFUSING: Auth made member "${name}" under another id, ${data.user.id}, instead of ${id}.`);
        if (ops.userState(id, email) !== "expected") {
          throw new Error(`REFUSING: Auth reported member "${name}" (${id}) created, but the verified database does not hold it with this run's email.`);
        }
        run.made.add(name);
      }
    });
  } catch (error) {
    await cleanup().catch((problem: unknown) => {
      throw new Error(`${message(error)} Cleanup after the failed setup also failed: ${message(problem)}`, { cause: error });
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
