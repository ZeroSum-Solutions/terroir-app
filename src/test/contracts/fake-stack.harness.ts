// A recording fake of the verified stack for the fixture contracts: the owner psql
// session (runSql/runQuery) and the HTTP transport under the fixture's guarded
// fetch. It keeps a tiny model of what the fixture touches (Auth users, signup
// restaurants with their one member, the witness user and its restaurant) so a test can prove a refusal
// by what was NOT sent or changed. The real supabase-js clients run on top of it.
// The record check is modelled only for the three mismatches it names; the SQL
// itself is pinned by string tests and run for real only by the guarded live suites.
import type { PilotFreshDeps } from "../fixtures/pilot-fresh";
import { verifiedRun } from "./verified-run.harness";

export type Sent = { method: string; path: string };
type Restaurant = { name: string; member: string | null };

const uuid = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, "0")}`;
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export function fakeStack(home: string) {
  const run = verifiedRun(home);
  const db = {
    users: new Map<string, string>(),
    /** Users an Auth update blocked: they are listed as banned and cannot sign in. */
    banned: new Set<string>(),
    restaurants: new Map<string, Restaurant>(),
    /** Grants the exact revoke statement revoked. */
    revokedGrants: new Set<string>(),
    /** Member accounts that were announced (0198): their sign-up makes no restaurant. */
    announced: new Set<string>(),
    /** The `app_metadata` that an account was created with. */
    marks: new Map<string, object>(),
    /** Accounts that joined (0199), which gives them a row in actors. */
    joined: new Set<string>(),
    /** Operating groups the provisioning statement made and the cleanup has not removed. */
    groups: new Set<string>(),
  };
  const log = { sent: [] as Sent[], sql: [] as string[], queries: [] as string[] };
  const hooks = {
    /** Throw to fail an owner write (after it is logged). */
    sql: (_sql: string): void => undefined,
    /** Runs before each owner read. */
    query: (_sql: string): void => undefined,
    /** Auth makes the accounts under this id instead of the one asked for. */
    otherId: undefined as string | undefined,
    /** Return an error status to fail one Auth deletion. */
    deleteStatus: (_id: string): number => 200,
    /** Runs after each successful create, with its 1-based number. */
    created: (_n: number): void => undefined,
    /** Serve another witness than the owner session wrote. */
    witnessTampered: false,
    /** Auth answers from another database: created users are invisible to the owner session. */
    authElsewhere: false,
    createStatus: (_n: number): number => 200,
    /** Return an error status to fail one password sign-in. */
    signInStatus: (_email: string): number => 200,
    /** Return an error status to fail one Auth user update. */
    updateStatus: (_email: string): number => 200,
    /** Answers one database function; undefined (the default) is a missing function. `caller` is the account whose token it is. */
    rpc: (_name: string, _args: Record<string, unknown>, _caller?: string): unknown => undefined,
    /** Runs before each Auth admin read of a user, with its 1-based number. */
    authRead: (_n: number): void => undefined,
  };
  let authReads = 0;
  let created = 0;
  let witnesses = 0;

  const restaurantsOf = (user: string) => [...db.restaurants].filter(([, row]) => row.member === user).map(([id]) => id);

  /** The record check's three modelled mismatches; raises like the real DO block. */
  function recordCheck(sql: string): void {
    const check = sql.match(/DO \$record_check\$[\s\S]*?\$record_check\$;/);
    if (!check) return;
    for (const [, name, userId, email, , restaurantId, restaurantName] of check[0].matchAll(
      /\('([^']+)', '([^']+)'::uuid, '([^']+)', '([^']+)'::uuid, '([^']+)'::uuid, '([^']+)'\)/g)) {
      const found = db.users.get(userId);
      if (found !== undefined && found !== email) throw new Error(`FRESH_RECORD_MISMATCH: ${name}: Auth user has another email`);
      const restaurant = db.restaurants.get(restaurantId);
      if (restaurant && restaurant.name !== restaurantName) throw new Error(`FRESH_RECORD_MISMATCH: ${name}: signup restaurant has another name`);
      if (restaurant?.member && restaurant.member !== userId) throw new Error(`FRESH_RECORD_MISMATCH: ${name}: signup restaurant has another member`);
    }
  }

  function runSql(_target: unknown, sql: string): void {
    log.sql.push(sql);
    hooks.sql(sql);
    recordCheck(sql);
    const witness = sql.match(/^INSERT INTO auth\.users [\s\S]*?VALUES \('[^']+', '([^']+)'::uuid, 'authenticated', 'authenticated',\s+'([^']+)'[\s\S]*?'restaurant_name', '([^']+)'\)/);
    if (witness) {
      db.users.set(witness[1], witness[2]);
      witnesses += 1;
      db.restaurants.set(uuid("7000", witnesses), { name: witness[3], member: witness[1] });
    }
    const unwitness = sql.match(/^DELETE FROM public\.restaurants r WHERE r\.name = '([^']+)'[\s\S]*?DELETE FROM auth\.users WHERE id = '([^']+)'::uuid AND email = '([^']+)';$/);
    if (unwitness) {
      for (const [id, row] of db.restaurants) if (row.name === unwitness[1] && row.member === unwitness[2]) db.restaurants.delete(id);
      if (db.users.get(unwitness[2]) === unwitness[3]) db.users.delete(unwitness[2]);
    }
    if (sql.includes("DELETE FROM public.restaurants r\nWHERE (r.id, r.name) IN (")) {
      const list = sql.slice(sql.indexOf("WHERE (r.id, r.name) IN ("), sql.indexOf("AND NOT EXISTS"));
      for (const [, id, name] of list.matchAll(/\('([^']+)'::uuid, '([^']+)'\)/g)) {
        if (db.restaurants.get(id)?.name === name) db.restaurants.delete(id);
      }
    }
    const ids = [...sql.matchAll(/'([0-9a-f-]{36})'::uuid/g)].map(([, id]) => id);
    if (sql.includes("public.open_member_signup(id)")) for (const id of ids) db.announced.add(id);
    if (sql.includes("DELETE FROM member_internal.accounts a")) {
      for (const [, id, email] of sql.matchAll(/\('([0-9a-f-]{36})'::uuid, '([^']+)'\)/g)) if (db.users.get(id) === email && !db.joined.has(id) && restaurantsOf(id).length === 0) db.users.delete(id);
      for (const id of ids) if (!db.users.has(id)) db.announced.delete(id);
    }
    const group = sql.match(/INSERT INTO public\.operating_groups \(id, name\) VALUES\n  \('([^']+)'/);
    if (group) db.groups.add(group[1]);
    const ungroup = sql.match(/DELETE FROM public\.operating_groups WHERE id = '([^']+)'/);
    if (ungroup) db.groups.delete(ungroup[1]);
    const revoke = sql.match(/^DO \$pilot_fresh_revoke\$[\s\S]*WHERE id = '([^']+)'::uuid AND actor_id/);
    if (revoke) {
      if (db.revokedGrants.has(revoke[1])) throw new Error("PILOT_FRESH_REVOKE: 0 grant(s) revoked, expected exactly 1");
      db.revokedGrants.add(revoke[1]);
    }
    const agent = sql.match(/DELETE FROM public\.restaurants WHERE id = '([^']+)'::uuid AND name = '([^']+)';\n  GET DIAGNOSTICS removed/);
    if (agent) {
      const row = db.restaurants.get(agent[1]);
      if (row?.name !== agent[2]) throw new Error("AGENT_SIGNUP_MISSING: the captured signup restaurant is not in the verified database with its name");
      db.restaurants.delete(agent[1]);
    }
  }

  function runQuery(_target: unknown, sql: string): string[] {
    log.queries.push(sql);
    hooks.query(sql);
    if (sql.startsWith("DO $record_check$")) {
      recordCheck(sql);
      return [];
    }
    const state = sql.match(/u\.email = '([^']+)' FROM auth\.users u WHERE u\.id = '([^']+)'::uuid/);
    if (state) {
      const email = db.users.get(state[2]);
      return email === undefined ? [] : [email === state[1] ? "t" : "f"];
    }
    const grant = sql.match(/^SELECT revoked_at IS NULL FROM public\.scope_grants\s+WHERE id = '([^']+)'::uuid AND actor_id = '[^']+'::uuid$/);
    if (grant) return [db.revokedGrants.has(grant[1]) ? "f" : "t"];
    if (/^SELECT a\.account_id FROM member_internal\.accounts a WHERE a\.account_id IN \([^)]+\) AND NOT EXISTS \(SELECT 1 FROM auth\.users u WHERE u\.id = a\.account_id\)$/.test(sql)) {
      return [...db.announced].filter((id) => sql.includes(`'${id}'::uuid`) && !db.users.has(id));
    }
    if (sql.startsWith("SELECT 'actor', a.auth_user_id")) {
      // Each part of the statement answers for its own table, and only for the ids and emails it names.
      const part = (start: string) => sql.split("\n").find((line) => line.includes(start)) ?? "";
      const byId = (line: string, ids: Iterable<string>) => [...ids].filter((id) => /\bu\.id IN|\ba\.a\w+_id IN/.test(line) && line.includes(`'${id}'::uuid`));
      const people = (line: string) => [...db.users].filter(([id, email]) => byId(line, [id]).length > 0 || (line.includes("u.email IN") && line.includes(`'${email}'`))).map(([id]) => id);
      const actors = part("SELECT 'actor', a.auth_user_id FROM public.actors a WHERE a.auth_user_id IN (");
      const users = part("SELECT 'account', u.id FROM auth.users u WHERE ");
      const venues = part("SELECT 'restaurant', m.restaurant_id FROM public.memberships m JOIN auth.users u ON u.id = m.user_id WHERE ");
      const announced = part("SELECT 'announcement', a.account_id FROM member_internal.accounts a WHERE a.account_id IN (");
      return [...byId(actors, db.joined).map((id) => `actor|${id}`), ...people(users).map((id) => `account|${id}`),
        ...people(venues).flatMap(restaurantsOf).map((id) => `restaurant|${id}`), ...byId(announced, db.announced).map((id) => `announcement|${id}`)];
    }
    const byEmail = sql.match(/^SELECT u\.id FROM auth\.users u WHERE u\.email = '([^']+)'$/);
    if (byEmail) return [...db.users].filter(([, email]) => email === byEmail[1]).map(([id]) => id);
    const groupRow = sql.match(/^SELECT 1 FROM public\.operating_groups WHERE id = '([^']+)'::uuid$/);
    if (groupRow) return db.groups.has(groupRow[1]) ? ["1"] : [];
    // A witness's restaurants by name, each with its count of other members.
    const named = sql.match(/FILTER \(WHERE m\.user_id <> '([^']+)'::uuid\) FROM public\.restaurants r LEFT JOIN public\.memberships m ON m\.restaurant_id = r\.id WHERE r\.name = '([^']+)' GROUP BY r\.id$/);
    if (named) {
      return [...db.restaurants].filter(([, row]) => row.name === named[2])
        .map(([id, row]) => `${id} ${row.member !== null && row.member !== named[1] ? 1 : 0}`);
    }
    const signup = sql.match(/m\.user_id = '([^']+)'::uuid AND m\.role = 'owner' AND r\.name = '([^']+)'/);
    if (signup) {
      return [...db.restaurants].filter(([, row]) => row.member === signup[1] && row.name === signup[2]).map(([id]) => id);
    }
    throw new Error(`fake stack: unexpected query ${sql.slice(0, 80)}`);
  }

  const transport: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? "GET").toUpperCase();
    log.sent.push({ method, path: url.pathname });
    if (method === "GET" && url.pathname === "/rest/v1/restaurants") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "") ?? "";
      const row = db.restaurants.get(id);
      if (!row || hooks.witnessTampered) return json([]);
      return json([{ id, name: row.name }]);
    }
    const read = url.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (method === "GET" && read) {
      authReads += 1;
      hooks.authRead(authReads);
      const email = hooks.authElsewhere ? undefined : db.users.get(read[1]);
      if (email === undefined) return json({ msg: "User not found" }, 404);
      return json({ id: read[1], email, aud: "authenticated" });
    }
    if (method === "GET" && url.pathname === "/auth/v1/admin/users") {
      const users = [...(hooks.authElsewhere ? [] : db.users)].map(([id, email]) => ({ id, email, aud: "authenticated", ...(db.banned.has(id) ? { banned_until: "2999-01-01T00:00:00Z" } : {}) }));
      return json({ users: Number(url.searchParams.get("page") ?? "1") > 1 ? [] : users, aud: "authenticated" });
    }
    if (method === "PUT" && read) {
      const email = db.users.get(read[1]) ?? "";
      const status = hooks.updateStatus(email);
      if (status !== 200) return json({ msg: "update failed" }, status);
      if ((JSON.parse(String(init?.body)) as { ban_duration?: string }).ban_duration) db.banned.add(read[1]);
      return json({ id: read[1], email, aud: "authenticated" });
    }
    const rpc = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_]+)$/);
    if (method === "POST" && rpc) {
      const answer = hooks.rpc(rpc[1], JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>, new Headers(init?.headers).get("Authorization")?.match(/^Bearer fake-token-(.+)$/)?.[1]);
      return answer === undefined ? json({ code: "PGRST202", message: "no such function" }, 404) : json(answer);
    }
    if (method === "POST" && url.pathname === "/auth/v1/admin/users") {
      created += 1;
      const status = hooks.createStatus(created);
      if (status !== 200) return json({ msg: "create failed" }, status);
      const body = JSON.parse(String(init?.body)) as { id?: string; email: string; app_metadata?: object; user_metadata?: { restaurant_name: string } };
      const id = hooks.otherId ?? body.id ?? uuid("8000", created);
      if (body.app_metadata) db.marks.set(id, body.app_metadata);
      if (!hooks.authElsewhere) {
        db.users.set(id, body.email);
        if (!db.announced.has(id)) db.restaurants.set(uuid("9000", created), { name: body.user_metadata?.restaurant_name ?? "My restaurant", member: id });
      }
      hooks.created(created);
      return json({ id, email: body.email, aud: "authenticated", app_metadata: body.app_metadata ?? {}, user_metadata: body.user_metadata });
    }
    // Password sign-in, the session's user read and signup, as Auth answers them.
    if (method === "POST" && url.pathname === "/auth/v1/token") {
      const body = JSON.parse(String(init?.body)) as { email: string };
      const id = [...db.users].find(([, email]) => email === body.email)?.[0];
      if (id === undefined || hooks.authElsewhere || db.banned.has(id)) return json({ error: "invalid_grant" }, 400);
      const status = hooks.signInStatus(body.email);
      if (status !== 200) return json({ msg: "sign-in failed" }, status);
      const user = { id, email: body.email, aud: "authenticated", app_metadata: {}, user_metadata: {} };
      return json({ access_token: `fake-token-${id}`, token_type: "bearer", expires_in: 3600, refresh_token: "fake-refresh", user });
    }
    if (method === "GET" && url.pathname === "/auth/v1/user") {
      const bearer = new Headers(init?.headers).get("Authorization")?.replace(/^Bearer fake-token-/, "") ?? "";
      const email = db.users.get(bearer);
      if (email === undefined) return json({ msg: "invalid token" }, 401);
      return json({ id: bearer, email, aud: "authenticated", app_metadata: {}, user_metadata: {} });
    }
    if (method === "POST" && url.pathname === "/auth/v1/signup") return json({ msg: "signups are not modelled" }, 422);
    const deletion = url.pathname.match(/^\/auth\/v1\/admin\/users\/([^/]+)$/);
    if (method === "DELETE" && deletion) {
      const status = hooks.deleteStatus(deletion[1]);
      if (status !== 200) return json({ msg: "delete failed" }, status);
      db.users.delete(deletion[1]);
      db.joined.delete(deletion[1]); // actors.auth_user_id is ON DELETE SET NULL (0152)
      for (const row of db.restaurants.values()) if (row.member === deletion[1]) row.member = null;
      return json({ id: deletion[1] });
    }
    return json({ msg: `fake stack: no route for ${method} ${url.pathname}` }, 404);
  };

  const deps: PilotFreshDeps = { guard: run.guard, runSql, runQuery, fetch: transport };
  const posts = () => log.sent.filter((sent) => sent.method === "POST").length;
  const deletes = () => log.sent.filter((sent) => sent.method === "DELETE").map((sent) => sent.path.split("/").pop()!);
  return { ...run, db, log, hooks, deps, posts, deletes };
}
