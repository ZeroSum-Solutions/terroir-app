// The guarded operations of the fresh pilot fixture. Every database change it makes
// goes through one of two doors, and each door re-proves the target first:
//
//   OWNER SQL   ownerTargetFor re-checks the runner's record (marker, lock, runner
//               pid and start time), and each statement batch runs in one
//               transaction behind the in-transaction cluster check (ownerScript).
//
//   HTTP        every client this fixture hands out (the Auth admin client, the
//               anonymous client and the JWT clients) sends through guardedFetch.
//               For EACH mutating request (any method but GET, HEAD and OPTIONS) it
//               re-checks the record and that both containers are still the ones the
//               runner inspected. Before ANY Auth write (every request to /auth/v1/
//               but a GET: admin calls, password sign-in, signup, logout) it first
//               reads a WITNESS (below): the batch's own one inside withWitness, or a
//               one-shot witness armed for that single request outside a batch. Then
//               it re-checks the record and the containers once more, immediately
//               before the request is dispatched.
//
// The witness proves AUTH's database before Auth's first write, not just the API's.
// The owner session (verified cluster, in-transaction check) inserts an Auth user
// with a random email straight into auth.users; handle_new_user() gives it a
// restaurant named after the same token. Before any Auth write of the batch:
//   - Auth's admin API must return that user, with that email, by its id (a read),
//     which only an Auth server reading the verified database can do; and
//   - the REST API must return the witness restaurant with its name.
// A batch whose witness Auth cannot see sends no write at all. The witness user and
// its restaurant are removed by owner SQL when the batch ends (a one-shot witness:
// once it was checked, before its request is dispatched).
//
// Limits, stated in docs/runbooks/local-stack.md: these are checks made just before a
// request, not a transaction around it; and requests made by anything but these
// clients (an app server, a browser) do not pass through here.

import { randomBytes } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import { VERIFICATION_VARIABLE, handedLiveVariables } from "../../../scripts/local/live-verification.mjs";

import {
  assertHttpStillVerified,
  freshId,
  loadFreshRuntimeEnv,
  ownerTargetFor,
  type Actor,
  type GuardOptions,
  type OwnerTarget,
  type PilotFreshActorName,
  type ProvisioningIds,
} from "./pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "./pilot-fresh-sql";

/**
 * Injection points for the guard tests. A live run (see assertNoLiveInjection) may
 * pass only onPlanned, beforeProvisioning and onWitness; the guard, the transport
 * and the owner session are always this module's own there.
 */
export type PilotFreshDeps = {
  guard?: GuardOptions;
  /** The transport under the guard; the global fetch by default. */
  fetch?: typeof fetch;
  runSql?: (target: OwnerTarget, sql: string) => void;
  runQuery?: (target: OwnerTarget, sql: string) => string[];
  /**
   * Runs once the run id is chosen and before the first database or Auth write, with
   * what the run will provision; a throw stops the run before anything is created.
   */
  onPlanned?: (planned: { runId: string; systemIdentifier: string; ids: ProvisioningIds }) => void | Promise<void>;
  /** Live tests only: runs after the signups and before the provisioning transaction. */
  beforeProvisioning?: (actors: Record<PilotFreshActorName, Actor>) => void | Promise<void>;
  /**
   * Runs with each witness token before that witness is written, so a caller can
   * record it (pnpm agent:viewer does); a throw stops the batch before the witness.
   */
  onWitness?: (token: string) => void | Promise<void>;
};

/** The Auth admin calls this fixture makes, and the two `pnpm demo:restaurant` adds. */
export type AdminAuth = Pick<SupabaseClient["auth"]["admin"], "createUser" | "deleteUser" | "listUsers" | "updateUserById">;

type Witness = { userId: string; email: string; name: string; restaurantId: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const signupRestaurantSql = (userId: string, restaurantName: string) =>
  `SELECT m.restaurant_id FROM public.memberships m JOIN public.restaurants r ON r.id = m.restaurant_id
        WHERE m.user_id = ${sqlLiteral(userId)}::uuid AND m.role = 'owner' AND r.name = ${sqlLiteral(restaurantName)}`;

/** The witness of one batch: an Auth user and a restaurant name, both from one random token. */
export function witnessFor(token: string): Omit<Witness, "restaurantId"> {
  return {
    userId: freshId(`witness-${token}`, "witness"),
    email: `pilot-fresh-witness-${token}@example.test`,
    name: `Pilot Fresh witness ${token}`,
  };
}

/**
 * The owner session's witness: an Auth user inserted straight into auth.users (the
 * token columns Auth reads are empty strings, not null), whose signup trigger makes
 * the witness restaurant.
 */
export function witnessInsertSql(armed: Omit<Witness, "restaurantId">): string {
  return `INSERT INTO auth.users (instance_id, id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
VALUES ('00000000-0000-0000-0000-000000000000', ${sqlLiteral(armed.userId)}::uuid, 'authenticated', 'authenticated',
  ${sqlLiteral(armed.email)}, '', '{}'::jsonb, jsonb_build_object('restaurant_name', ${sqlLiteral(armed.name)}),
  now(), now(), '', '', '', '');`;
}

/** Removes the witness restaurant (only while the witness is its one member) and the witness user. */
export function witnessDeleteSql(armed: Omit<Witness, "restaurantId">): string {
  return `DELETE FROM public.restaurants r WHERE r.name = ${sqlLiteral(armed.name)}
  AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.restaurant_id = r.id AND m.user_id = ${sqlLiteral(armed.userId)}::uuid)
  AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.restaurant_id = r.id AND m.user_id <> ${sqlLiteral(armed.userId)}::uuid);
DELETE FROM auth.users WHERE id = ${sqlLiteral(armed.userId)}::uuid AND email = ${sqlLiteral(armed.email)};`;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function requestOf(input: Parameters<typeof fetch>[0], init?: RequestInit): { url: string; method: string } {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
  return { url, method: method.toUpperCase() };
}

/**
 * Whether a request path could reach Auth: percent-decoded until it is stable, repeated
 * slashes and backslashes collapsed, case folded. A path that does not decode counts.
 */
export function reachesAuth(url: string): boolean {
  let path: string;
  try {
    path = new URL(url).pathname;
    for (let round = 0; round < 4 && /%[0-9a-f]{2}/i.test(path); round += 1) path = decodeURIComponent(path);
    if (/%[0-9a-f]{2}/i.test(path)) return true;
  } catch {
    return true;
  }
  return path.replace(/\\/g, "/").replace(/\/{2,}/g, "/").toLowerCase().includes("/auth/v1");
}

export type GuardedOps = ReturnType<typeof guardedOps>;

const INJECTABLE = ["guard", "fetch", "runSql", "runQuery"] as const;

/**
 * Refuses a caller-supplied guard, transport or owner session when this process
 * carries the verification marker or a live variable: a live run uses only the
 * record, the global fetch and psql that this module reads itself. The fake-stack
 * contracts inject all four and run with neither.
 */
export function assertNoLiveInjection(deps: PilotFreshDeps, env: Record<string, string | undefined> = process.env): void {
  const live = Boolean(env[VERIFICATION_VARIABLE]) || handedLiveVariables(env);
  const injected = INJECTABLE.filter((key) => deps[key] !== undefined);
  if (live && injected.length > 0) {
    throw new Error(`REFUSING: a live run (the verification marker or a live variable is set) takes no injected guard, fetch, runSql or runQuery; got: ${injected.join(", ")}.`);
  }
}

export function guardedOps(deps: PilotFreshDeps) {
  assertNoLiveInjection(deps);
  const runtime = loadFreshRuntimeEnv(deps.guard);
  const runSql = deps.runSql ?? runOwnerSql;
  const runQuery = deps.runQuery ?? runOwnerQuery;
  const transport = deps.fetch ?? fetch;
  const owner = (sql: string) => runSql(ownerTargetFor(runtime, deps.guard), sql);
  const ownerQuery = (sql: string) => runQuery(ownerTargetFor(runtime, deps.guard), sql);
  let witness: Witness | null = null;
  // supabase-js turns a thrown fetch into a returned error; the refusal is kept
  // here so the fixture throws it instead of reading it as a failed call.
  let refusal: Error | null = null;

  /** Reads a witness through Auth and through the API, with the service key, and compares both. */
  async function checkWitness(armed: Witness): Promise<void> {
    const key = runtime.serviceRoleKey;
    const headers = { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" };
    const auth = await transport(`${runtime.apiUrl}/auth/v1/admin/users/${armed.userId}`, { method: "GET", headers });
    const user: unknown = auth.ok ? await auth.json() : null;
    const seen = user !== null && typeof user === "object" ? user as Record<string, unknown> : null;
    if (seen?.id !== armed.userId || seen?.email !== armed.email) {
      throw new Error(`REFUSING: Auth at ${runtime.apiUrl} does not hold the witness user the verified owner session wrote, so it does not use the verified database. No Auth write was sent.`);
    }
    const url = `${runtime.apiUrl}/rest/v1/restaurants?select=id,name&id=eq.${armed.restaurantId}`;
    const response = await transport(url, { method: "GET", headers });
    const rows: unknown = response.ok ? await response.json() : null;
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] as Record<string, unknown> : null;
    if (row?.id !== armed.restaurantId || row?.name !== armed.name) {
      throw new Error(`REFUSING: the API at ${runtime.apiUrl} does not serve the witness the verified owner session wrote, so it is not the verified database. No Auth write was sent.`);
    }
  }

  const guardedFetch: typeof fetch = async (input, init) => {
    const { url, method } = requestOf(input, init);
    // Every Auth request but GET counts as an Auth write, HEAD and OPTIONS included,
    // whatever spelling of the path reaches it (`//auth/v1`, `/%61uth/v1`).
    const authWrite = method !== "GET" && reachesAuth(url);
    if (authWrite || !SAFE_METHODS.has(method)) {
      try {
        assertHttpStillVerified(runtime, deps.guard);
        if (authWrite) {
          // Inside a batch its witness; outside one, a witness for this request alone.
          if (witness !== null) await checkWitness(witness);
          else await underWitness(async () => undefined);
          // The witness reads took time: the lock, the record and the containers are
          // checked again, immediately before this request is dispatched.
          assertHttpStillVerified(runtime, deps.guard);
        }
      } catch (error) {
        refusal ??= error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    }
    return transport(input, init);
  };

  /**
   * Writes a fresh witness in the owner session, checks that Auth and the API both
   * serve it, runs `body` with it, and removes it again whatever happens.
   */
  async function underWitness<T>(body: (armed: Witness) => Promise<T>): Promise<T> {
    const token = randomBytes(12).toString("hex");
    await deps.onWitness?.(token);
    const armed = witnessFor(token);
    owner(witnessInsertSql(armed));
    let failure: unknown = null;
    try {
      const lines = ownerQuery(signupRestaurantSql(armed.userId, armed.name));
      if (lines.length !== 1 || !UUID.test(lines[0])) throw new Error("REFUSING: the witness user got no witness restaurant in the verified database.");
      const checked = { ...armed, restaurantId: lines[0] };
      await checkWitness(checked);
      return await body(checked);
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        owner(witnessDeleteSql(armed));
      } catch (error) {
        // Never hides the body's own failure; reported alone when there is none.
        if (failure === null) throw error;
      }
    }
  }

  const client = (key: string, headers?: Record<string, string>): SupabaseClient => createClient(runtime.apiUrl, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: guardedFetch, ...(headers ? { headers } : {}) },
  });
  const admin = client(runtime.serviceRoleKey).auth.admin;

  return {
    runtime,
    owner,
    ownerQuery,
    admin: (): AdminAuth => admin,
    /** The first refusal the guarded fetch raised since the last call, if any. */
    takeRefusal(): Error | null {
      const taken = refusal;
      refusal = null;
      return taken;
    },
    anon: () => client(runtime.publishableKey),
    jwt: (accessToken: string) => client(runtime.publishableKey, { Authorization: `Bearer ${accessToken}` }),

    /**
     * Runs one Auth batch under a fresh witness (see the header): the owner session
     * writes it, Auth and the API must both serve it before the batch starts, and it
     * is removed afterwards.
     */
    async withWitness<T>(batch: () => Promise<T>): Promise<T> {
      return underWitness(async (armed) => {
        witness = armed;
        try {
          return await batch();
        } finally {
          witness = null;
        }
      });
    },

    /**
     * The owner session's view of one Auth user: "expected" (present with the
     * run's email), "absent", or "foreign" (the id holds another identity).
     */
    userState(userId: string, email: string): "expected" | "absent" | "foreign" {
      if (!UUID.test(userId)) throw new Error("REFUSING: Auth returned a user id that is not a uuid.");
      const lines = ownerQuery(`SELECT u.email = ${sqlLiteral(email)} FROM auth.users u WHERE u.id = ${sqlLiteral(userId)}::uuid`);
      if (lines.length === 0) return "absent";
      return lines.length === 1 && lines[0] === "t" ? "expected" : "foreign";
    },

    /** The one restaurant handle_new_user() gave a signup, read in the owner session. */
    signupRestaurant(userId: string, restaurantName: string): string | null {
      const lines = ownerQuery(signupRestaurantSql(userId, restaurantName));
      return lines.length === 1 && UUID.test(lines[0]) ? lines[0] : null;
    },
  };
}
