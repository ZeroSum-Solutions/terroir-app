// Witnesses a killed process left behind. A witness (./pilot-fresh-guarded) is an
// Auth user and its signup restaurant, both named from one random token, that the
// owner session writes before an Auth batch and removes when the batch ends. A
// process killed in between leaves both. A caller that recorded each token before
// its witness was written (the onWitness hook; `pnpm agent:viewer` keeps them in its
// run record) removes exactly those here, under the same ownership checks: the user
// must hold the witness email (or be absent), and every restaurant with the witness
// name must have no member but the witness user. Every recorded witness is checked
// before any is removed; owner SQL only, no Auth write.
import { guardedOps, witnessDeleteSql, witnessFor, type GuardedOps, type PilotFreshDeps } from "./pilot-fresh-guarded";
import { sqlLiteral } from "./pilot-fresh-sql";

type Armed = ReturnType<typeof witnessFor>;
type WitnessState = { user: "expected" | "absent" | "foreign"; restaurants: string[] };

const TOKEN = /^[0-9a-f]{24}$/;

/** Each restaurant with the witness name, as "<id> <members other than the witness user>". */
export function witnessRestaurantsSql(armed: Armed): string {
  return `SELECT r.id::text || ' ' || count(m.user_id) FILTER (WHERE m.user_id <> ${sqlLiteral(armed.userId)}::uuid) FROM public.restaurants r LEFT JOIN public.memberships m ON m.restaurant_id = r.id WHERE r.name = ${sqlLiteral(armed.name)} GROUP BY r.id`;
}

function witnessesOf(tokens: unknown): Armed[] {
  if (!Array.isArray(tokens) || !tokens.every((token) => typeof token === "string" && TOKEN.test(token))) {
    throw new Error("REFUSING: the recorded witness tokens are not each 24 hex characters; nothing was changed.");
  }
  return [...new Set(tokens as string[])].map(witnessFor);
}

function stateOf(ops: GuardedOps, armed: Armed): WitnessState {
  return { user: ops.userState(armed.userId, armed.email), restaurants: ops.ownerQuery(witnessRestaurantsSql(armed)) };
}

const isGone = (state: WitnessState) => state.user === "absent" && state.restaurants.length === 0;

function assertOwned(armed: Armed, state: WitnessState): void {
  if (state.user === "foreign") {
    throw new Error(`REFUSING: the recorded witness user ${armed.userId} holds another email in the verified database; nothing was changed.`);
  }
  if (state.restaurants.some((line) => !/^\S+ 0$/.test(line))) {
    throw new Error(`REFUSING: a restaurant named "${armed.name}" has a member other than its witness user; nothing was changed.`);
  }
}

/** Checks the recorded witnesses read-only; returns how many are still present. */
export async function checkPilotFreshWitnesses(tokens: unknown, deps: PilotFreshDeps = {}): Promise<number> {
  const ops = guardedOps(deps);
  let present = 0;
  for (const armed of witnessesOf(tokens)) {
    const state = stateOf(ops, armed);
    assertOwned(armed, state);
    if (!isGone(state)) present += 1;
  }
  return present;
}

/**
 * Removes the recorded witnesses that are still present and confirms each is gone.
 * Refuses, changing nothing, when any of them is not the witness its token names.
 * Returns how many were removed.
 */
export async function removePilotFreshWitnesses(tokens: unknown, deps: PilotFreshDeps = {}): Promise<number> {
  const ops = guardedOps(deps);
  const witnesses = witnessesOf(tokens);
  const states = witnesses.map((armed) => {
    const state = stateOf(ops, armed);
    assertOwned(armed, state);
    return state;
  });
  let removed = 0;
  witnesses.forEach((armed, index) => {
    if (isGone(states[index])) return;
    // The delete is itself conditional on the email and the membership.
    ops.owner(witnessDeleteSql(armed));
    if (!isGone(stateOf(ops, armed))) {
      throw new Error(`Fresh pilot fixture witness "${armed.name}" was not removed: its user or its restaurant remains.`);
    }
    removed += 1;
  });
  return removed;
}
