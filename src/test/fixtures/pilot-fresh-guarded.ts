// The guarded operations of the fresh pilot fixture. Every database change it makes
// goes through one of two doors, and each door re-proves the target first:
//
//   OWNER SQL   ownerTargetFor re-checks the runner's record (marker, lock, runner
//               pid and start time), and each statement batch runs in one
//               transaction behind the in-transaction cluster check (ownerScript).
//
//   HTTP        every client this fixture hands out (the Auth admin client, the
//               anonymous client and the JWT clients) sends through guardedFetch.
//               Immediately before EACH mutating request (any method but GET, HEAD
//               and OPTIONS), it re-checks the record and that both containers are
//               still the ones the runner inspected. Before each Auth admin write it
//               also reads the batch's WITNESS through the API: a row the guarded
//               owner transaction wrote with a random token. Seeing it proves the
//               API serves the very database the owner session verified.
//
// Auth's own database is proven per user: after each create, before the next
// create or any delete, the owner session must hold that user with the run's
// email (confirmUser). A user Auth reports that the verified database does not
// hold is never deleted through the API; it is reported as stranded.
//
// Limits, stated in docs/runbooks/local-stack.md: these are checks made just
// before a request, not a transaction around it; the first create of a batch is
// sent before Auth's database is confirmed for that user; and requests made by
// anything but these clients (an app server, a browser) do not pass through here.

import { randomBytes } from "node:crypto";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

import {
  assertHttpStillVerified,
  freshId,
  loadFreshRuntimeEnv,
  ownerTargetFor,
  type GuardOptions,
  type OwnerTarget,
} from "./pilot-fresh-env";
import { runOwnerQuery, runOwnerSql, sqlLiteral } from "./pilot-fresh-sql";

/** Injection points for the guard tests; live suites call with none. */
export type PilotFreshDeps = {
  guard?: GuardOptions;
  /** The transport under the guard; the global fetch by default. */
  fetch?: typeof fetch;
  runSql?: (target: OwnerTarget, sql: string) => void;
  runQuery?: (target: OwnerTarget, sql: string) => string[];
};

/** The Auth admin calls this fixture makes. */
export type AdminAuth = Pick<SupabaseClient["auth"]["admin"], "createUser" | "deleteUser">;

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function requestOf(input: Parameters<typeof fetch>[0], init?: RequestInit): { url: string; method: string } {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
  return { url, method: method.toUpperCase() };
}

export type GuardedOps = ReturnType<typeof guardedOps>;

export function guardedOps(deps: PilotFreshDeps) {
  const runtime = loadFreshRuntimeEnv(deps.guard);
  const runSql = deps.runSql ?? runOwnerSql;
  const runQuery = deps.runQuery ?? runOwnerQuery;
  const transport = deps.fetch ?? fetch;
  const owner = (sql: string) => runSql(ownerTargetFor(runtime, deps.guard), sql);
  const ownerQuery = (sql: string) => runQuery(ownerTargetFor(runtime, deps.guard), sql);
  let witness: { id: string; name: string } | null = null;
  // supabase-js turns a thrown fetch into a returned error; the refusal is kept
  // here so the fixture throws it instead of reading it as a failed call.
  let refusal: Error | null = null;

  /** Reads the armed witness through the API, with the service key, and compares it. */
  async function checkWitness(): Promise<void> {
    if (witness === null) throw new Error("REFUSING: no witness is armed for this Auth batch.");
    const url = `${runtime.apiUrl}/rest/v1/restaurants?select=id,name&id=eq.${witness.id}`;
    const key = runtime.serviceRoleKey;
    const response = await transport(url, { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" } });
    const rows: unknown = response.ok ? await response.json() : null;
    const row = Array.isArray(rows) && rows.length === 1 ? rows[0] as Record<string, unknown> : null;
    if (row?.id !== witness.id || row?.name !== witness.name) {
      throw new Error(`REFUSING: the API at ${runtime.apiUrl} does not serve the witness the verified owner session wrote, so it is not the verified database. No Auth write was sent.`);
    }
  }

  const guardedFetch: typeof fetch = async (input, init) => {
    const { url, method } = requestOf(input, init);
    if (!SAFE_METHODS.has(method)) {
      try {
        assertHttpStillVerified(runtime, deps.guard);
        if (new URL(url).pathname.startsWith("/auth/v1/admin/")) await checkWitness();
      } catch (error) {
        refusal ??= error instanceof Error ? error : new Error(String(error));
        throw error;
      }
    }
    return transport(input, init);
  };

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
     * Runs one Auth batch under a fresh witness: the owner session writes it, the
     * API must serve it before the batch starts, and it is removed afterwards. The
     * witness is a restaurant row with no member, named after a random token.
     */
    async withWitness<T>(batch: () => Promise<T>): Promise<T> {
      const token = randomBytes(12).toString("hex");
      const armed = { id: freshId(`witness-${token}`, "witness"), name: `Pilot Fresh witness ${token}` };
      owner(`INSERT INTO public.restaurants (id, name) VALUES (${sqlLiteral(armed.id)}, ${sqlLiteral(armed.name)});`);
      witness = armed;
      let failure: unknown = null;
      try {
        await checkWitness();
        return await batch();
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        witness = null;
        try {
          owner(`DELETE FROM public.restaurants WHERE id = ${sqlLiteral(armed.id)} AND name = ${sqlLiteral(armed.name)};`);
        } catch (error) {
          // Never hides the batch's own failure; reported alone when there is none.
          if (failure === null) throw error;
        }
      }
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
      const lines = ownerQuery(`SELECT m.restaurant_id FROM public.memberships m JOIN public.restaurants r ON r.id = m.restaurant_id
        WHERE m.user_id = ${sqlLiteral(userId)}::uuid AND m.role = 'owner' AND r.name = ${sqlLiteral(restaurantName)}`);
      return lines.length === 1 && UUID.test(lines[0]) ? lines[0] : null;
    },
  };
}
