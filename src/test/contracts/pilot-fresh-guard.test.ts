// The shared live fixture's guards, with no database: every owner statement and
// every mutating HTTP request re-checks the runner's record first, each owner
// statement carries the cluster check inside its own transaction, and each Auth
// admin write also needs the batch's witness served back through the API. psql
// and the HTTP transport are recording fakes (./fake-stack.harness), so a
// refusal is proven by what was NOT sent.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import { OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import { journalDirFor } from "../../../scripts/local/live-journal.mjs";
import { VERIFICATION_VARIABLE } from "../../../scripts/local/live-verification.mjs";
import {
  checkPendingPilotFreshRun, cleanupPilotFreshRun, createPilotFreshFixture, freshId,
} from "../fixtures/pilot-fresh";
import { reachesAuth } from "../fixtures/pilot-fresh-guarded";
import { ownerScript } from "../fixtures/pilot-fresh-sql";
import { fakeStack } from "./fake-stack.harness";
import { CLUSTER, DB, inspectAs, issueAs } from "./verified-run.harness";

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "pilot-fresh-guard-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

const WITNESS_INSERT = /^INSERT INTO auth\.users [\s\S]*'f153a000-[^']+'::uuid, 'authenticated', 'authenticated',\s+'pilot-fresh-witness-[0-9a-f]{24}@example\.test'[\s\S]*'Pilot Fresh witness [0-9a-f]{24}'\)/;
const WITNESS_DELETE = /^DELETE FROM public\.restaurants r WHERE r\.name = 'Pilot Fresh witness [0-9a-f]{24}'[\s\S]*DELETE FROM auth\.users WHERE id = /;
/** The undo journal entries on disk under the test HOME. */
const journal = (): Record<string, unknown>[] => {
  const dir = journalDirFor(home);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((name) => JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, unknown>);
};
const authReads = (sent: { method: string; path: string }[]) =>
  sent.filter((one) => one.method === "GET" && one.path.startsWith("/auth/v1/admin/users/")).length;

describe("the fixture's guarded operations", () => {
  it("provisions under a witness, binds the record to the verified cluster and removes everything on cleanup", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    expect(stack.posts()).toBe(7);
    expect(stack.log.sql[0]).toMatch(WITNESS_INSERT);
    expect(stack.log.sql[1]).toMatch(WITNESS_DELETE);
    expect(stack.log.sql[2]).toContain("INSERT INTO public.operating_groups");
    // The witness was read through Auth and through the API before the batch and
    // before each of the seven creates.
    expect(authReads(stack.log.sent)).toBe(8);
    expect(stack.log.sent.filter((sent) => sent.method === "GET")).toHaveLength(16);
    const record = fixture.record();
    expect(record.systemIdentifier).toBe(CLUSTER);
    expect(Object.values(record.signupRestaurantIds)).toHaveLength(7);
    expect(fixture.verification()).toMatchObject({ nonce: stack.env[VERIFICATION_VARIABLE], systemIdentifier: CLUSTER });
    expect(await fixture.cleanup()).toEqual({ kind: "removed" });
    expect(stack.deletes()).toHaveLength(7);
    expect(stack.db.users.size).toBe(0);
    expect(stack.db.restaurants.size).toBe(0);
  });

  it("refuses cleanup once the lock is lost: no owner statement and no Auth deletion run", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    const statements = stack.log.sql.length;
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(fixture.cleanup()).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    await expect(fixture.revoke("revoked")).rejects.toThrow(/REFUSING/);
    expect(stack.log.sql).toHaveLength(statements);
    expect(journal()).toEqual([]);
    expect(stack.deletes()).toEqual([]);
  });

  it("journals the revocation before it is sent, revokes exactly that grant at that time, and drops the entry after cleanup", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    let seen: Record<string, unknown>[] | null = null;
    stack.hooks.sql = (sql) => { if (sql.includes("revoked_at")) seen = journal(); };
    await fixture.revoke("revoked");
    const grantId = freshId(fixture.runId, "grant-revoked");
    const revokedBy = freshId(fixture.runId, "actor-revoked");
    // The entry was on disk when the change went out, naming the exact time the change used.
    expect(seen).toEqual([expect.objectContaining({
      kind: "grant_revoked", runId: fixture.runId, systemIdentifier: CLUSTER, grantId, revokedBy, prior: null,
    })]);
    const at = String(seen![0].changed);
    const sent = stack.log.sql.at(-1)!;
    expect(sent).toContain(`SET revoked_at = '${at}'::timestamptz, revoked_by_actor_id = '${revokedBy}'::uuid`);
    expect(sent).toContain(`WHERE id = '${grantId}'::uuid AND actor_id = '${revokedBy}'::uuid AND revoked_at IS NULL;`);
    expect(sent).toMatch(/IF touched <> 1 THEN\s+RAISE EXCEPTION 'PILOT_FRESH_REVOKE/);
    expect(journal()).toHaveLength(1);
    // A second revoke finds the grant revoked and writes nothing.
    const statements = stack.log.sql.length;
    await expect(fixture.revoke("revoked")).rejects.toThrow(/is not active, so it cannot be revoked/);
    expect(stack.log.sql).toHaveLength(statements);
    expect(journal()).toHaveLength(1);
    expect(await fixture.cleanup()).toEqual({ kind: "removed" });
    expect(journal()).toEqual([]);
  });

  it("arms a one-shot witness for an Auth write outside a batch: the password sign-in goes out only after it was served", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    const [statements, sent] = [stack.log.sql.length, stack.log.sent.length];
    const { accessToken } = await fixture.createJwtClient("a1");
    expect(accessToken).toBe(`fake-token-${fixture.actors.a1.id}`);
    // The owner session wrote the witness and removed it again around the one sign-in.
    const owner = stack.log.sql.slice(statements);
    expect(owner).toHaveLength(2);
    expect(owner[0]).toMatch(WITNESS_INSERT);
    expect(owner[1]).toMatch(WITNESS_DELETE);
    const after = stack.log.sent.slice(sent).map((one) => `${one.method} ${one.path.replace(/[0-9a-f-]{36}$/, ":id")}`);
    expect(after).toEqual(["GET /auth/v1/admin/users/:id", "GET /rest/v1/restaurants", "POST /auth/v1/token", "GET /auth/v1/user"]);
  });

  it("sends no sign-in and no signup once Auth uses another database than the verified one (the review's probe)", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    stack.hooks.authElsewhere = true;
    const sent = stack.log.sent.length;
    const signIn = await fixture.createJwtClient("a1").then(() => null, (failure: unknown) => failure);
    const { error } = await fixture.createAnonymousClient().auth.signUp({ email: "probe@example.test", password: "Probe-password-1!" });
    const writes = stack.log.sent.slice(sent).filter((one) => one.method !== "GET");
    expect(writes).toEqual([]);
    expect(String(signIn)).toMatch(/Auth at .* does not hold the witness user .* No Auth write was sent/);
    expect(error).not.toBeNull();
    // Each refused request's witness was removed again.
    expect(stack.db.users.size).toBe(7);
  });

  it("treats every Auth request but GET as a write, HEAD and OPTIONS included", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    stack.hooks.authElsewhere = true;
    const auth = fixture.createAnonymousClient().auth as unknown as { fetch: typeof fetch; url: string };
    const sent = stack.log.sent.length;
    for (const method of ["HEAD", "OPTIONS"]) {
      await expect(auth.fetch(`${auth.url}/logout`, { method })).rejects.toThrow(/does not hold the witness user .* No Auth write was sent/);
    }
    expect(stack.log.sent.slice(sent).filter((one) => one.method !== "GET")).toEqual([]);
    expect(stack.db.users.size).toBe(7);
  });

  it("treats every spelling of an Auth path as Auth: repeated slashes, percent-encoding, case", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    stack.hooks.authElsewhere = true;
    const auth = fixture.createAnonymousClient().auth as unknown as { fetch: typeof fetch; url: string };
    const sent = stack.log.sent.length;
    for (const spelling of ["//auth/v1", "/%61uth/v1", "/%2561uth/v1", "/AUTH/V1", "/rest/v1/..//auth/v1"]) {
      const url = auth.url.replace("/auth/v1", spelling);
      for (const method of ["HEAD", "POST"]) {
        await expect(auth.fetch(`${url}/token`, { method }), `${method} ${spelling}`).rejects.toThrow(/No Auth write was sent/);
      }
    }
    expect(stack.log.sent.slice(sent).filter((one) => one.method !== "GET")).toEqual([]);
    expect(stack.db.users.size).toBe(7);
    expect(reachesAuth("http://127.0.0.1:58321/%E0%A4%A/token")).toBe(true); // does not decode: counted
    expect(reachesAuth("http://127.0.0.1:58321/rest/v1/restaurants?next=/auth/v1")).toBe(false);
  });

  it("refuses once the runner's record changed after the fixture was created (identity changed after issuance)", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    const statements = stack.log.sql.length;
    stack.env[VERIFICATION_VARIABLE] = issueAs(home, "7400000000000000002");
    await expect(fixture.revoke("revoked")).rejects.toThrow(/record changed after this suite started/);
    await expect(fixture.cleanup()).rejects.toThrow(/record changed after this suite started/);
    expect(stack.log.sql).toHaveLength(statements);
    expect(journal()).toEqual([]);
    expect(stack.deletes()).toEqual([]);
  });

  it("refuses the Auth deletions when a container was replaced after the runner inspected it", async () => {
    const stack = fakeStack(home);
    const fixture = await createPilotFreshFixture(stack.deps);
    stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[1].name]: "id-replaced" });
    await expect(fixture.cleanup()).rejects.toThrow(/is not the container the runner verified/);
    expect(stack.deletes()).toEqual([]);
    expect(stack.db.users.size).toBe(7);
  });

  it("creates no Auth user when a container was replaced before provisioning", async () => {
    const stack = fakeStack(home);
    stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[0].name]: "id-replaced" });
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/is not the container the runner verified/);
    expect(stack.posts()).toBe(0);
    // Only the witness reads went to Auth; no Auth write was dispatched.
    expect(stack.log.sent.filter((sent) => sent.path.startsWith("/auth/") && sent.method !== "GET")).toEqual([]);
  });

  it("stops a batch whose lock is lost after the first create before the next request goes out", async () => {
    const stack = fakeStack(home);
    stack.hooks.created = (n) => { if (n === 1) rmSync(lockDirFor(home), { recursive: true, force: true }); };
    const failure = createPilotFreshFixture(stack.deps);
    await expect(failure).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    // The rollback is refused too, and names the user it could not remove.
    await expect(failure).rejects.toThrow(/the rollback was refused .*these Auth user\(s\) may remain: "a1" \(00000000-0000-4000-8000-000000000001\)/);
    expect(stack.posts()).toBe(1);
    expect(stack.deletes()).toEqual([]);
  });

  it("stops a batch whose container is replaced mid-way at the next mutating request, rollback deletions included", async () => {
    const stack = fakeStack(home);
    stack.hooks.created = (n) => {
      if (n === 2) stack.inspect.current = inspectAs({ [OWNED_ENDPOINTS[1].name]: "id-replaced" });
    };
    const failure = createPilotFreshFixture(stack.deps);
    await expect(failure).rejects.toThrow(/^REFUSING: .*is not the container the runner verified/);
    await expect(failure).rejects.toThrow(/these Auth user\(s\) may remain: "a1" \([^)]+\), "a1Cost" \([^)]+\)\.$/);
    expect(stack.posts()).toBe(2);
    expect(stack.deletes()).toEqual([]);
  });

  it("sends no Auth write when the API does not serve the owner session's witness", async () => {
    const stack = fakeStack(home);
    stack.hooks.witnessTampered = true;
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/does not serve the witness .* No Auth write was sent/);
    expect(stack.posts()).toBe(0);
    expect(stack.log.sql).toHaveLength(2);
    expect(stack.log.sql[0]).toMatch(WITNESS_INSERT);
    expect(stack.log.sql[1]).toMatch(WITNESS_DELETE);
    expect(stack.db.restaurants.size).toBe(0);
    expect(stack.db.users.size).toBe(0);
  });

  it("sends no Auth write at all when Auth uses a database other than the verified one", async () => {
    const stack = fakeStack(home);
    stack.hooks.authElsewhere = true;
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/Auth at .* does not hold the witness user .* No Auth write was sent/);
    expect(stack.posts()).toBe(0);
    expect(stack.deletes()).toEqual([]);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
    expect(stack.log.sql).toHaveLength(2);
    expect(stack.db.users.size).toBe(0);
  });

  it("re-checks the lock after the witness read and dispatches nothing when it was lost during that read", async () => {
    const stack = fakeStack(home);
    // Read 1 is the batch's own check; read 2 is the check in front of the first create.
    stack.hooks.authRead = (n) => { if (n === 2) rmSync(lockDirFor(home), { recursive: true, force: true }); };
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    expect(authReads(stack.log.sent)).toBe(2);
    expect(stack.posts()).toBe(0);
    expect(stack.log.sent.filter((sent) => sent.method !== "GET")).toEqual([]);
  });

  it("cleans up a persisted run record under the same guards", async () => {
    const stack = fakeStack(home);
    const record = (await createPilotFreshFixture(stack.deps)).record();
    expect(JSON.stringify(record)).not.toMatch(/password|Terroir1-/);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(cleanupPilotFreshRun(record, stack.deps)).rejects.toThrow(/REFUSING/);
    expect(stack.deletes()).toEqual([]);
  });
});

describe("caller-supplied dependencies under a live marker", () => {
  // A live run gets the marker and the live flag in its own environment; the fake
  // stack injects its guard, transport and owner session through deps instead.
  const INJECTED = /^REFUSING: a live run \(the verification marker or a live variable is set\) takes no injected guard, fetch, runSql or runQuery; got: /;
  afterEach(() => { vi.unstubAllEnvs(); });

  const nothingSent = (stack: ReturnType<typeof fakeStack>) => {
    expect(stack.log.sql).toEqual([]);
    expect(stack.log.sent).toEqual([]);
    expect(journal()).toEqual([]);
  };

  it("refuses the injected guard, transport and owner session when the marker is set", async () => {
    const stack = fakeStack(home);
    vi.stubEnv(VERIFICATION_VARIABLE, "a".repeat(64));
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(INJECTED);
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(/got: guard, fetch, runSql, runQuery\.$/);
    nothingSent(stack);
  });

  it.each(["guard", "fetch", "runSql", "runQuery"] as const)("refuses %s alone when the marker is set", async (key) => {
    const stack = fakeStack(home);
    vi.stubEnv(VERIFICATION_VARIABLE, "a".repeat(64));
    await expect(createPilotFreshFixture({ [key]: stack.deps[key] })).rejects.toThrow(new RegExp(`got: ${key}\\.$`));
    nothingSent(stack);
  });

  it("refuses them when only the live flag is set, and in the teardown entry points too", async () => {
    const stack = fakeStack(home);
    const record = (await createPilotFreshFixture(stack.deps)).record();
    const sent = stack.log.sent.length;
    const statements = stack.log.sql.length;
    vi.stubEnv("RUN_PILOT_FRESH_LIVE_TESTS", "1");
    await expect(createPilotFreshFixture(stack.deps)).rejects.toThrow(INJECTED);
    await expect(cleanupPilotFreshRun(record, stack.deps)).rejects.toThrow(INJECTED);
    const pending = { runId: record.runId, systemIdentifier: record.systemIdentifier, ids: record.ids };
    await expect(checkPendingPilotFreshRun(pending, stack.deps)).rejects.toThrow(INJECTED);
    expect(stack.log.sent).toHaveLength(sent);
    expect(stack.log.sql).toHaveLength(statements);
    expect(stack.deletes()).toEqual([]);
  });

  it("keeps the hooks a live run may pass, and accepts injection without a marker", async () => {
    const stack = fakeStack(home);
    const planned: string[] = [];
    const fixture = await createPilotFreshFixture({ ...stack.deps, onPlanned: (run) => { planned.push(run.runId); } });
    expect(planned).toEqual([fixture.runId]);
    expect(await fixture.cleanup()).toEqual({ kind: "removed" });
  });
});

describe("ownerScript", () => {
  const target = { dbUrl: DB, ownerRole: "postgres", systemIdentifier: CLUSTER };

  it("checks the cluster and the role inside the transaction before the body", () => {
    const script = ownerScript(target, "UPDATE public.x SET y = 1;");
    const at = (text: string) => script.indexOf(text);
    expect(at("BEGIN;")).toBeGreaterThan(-1);
    expect(at("BEGIN;")).toBeLessThan(at("CLUSTER_MISMATCH"));
    expect(at("CLUSTER_MISMATCH")).toBeLessThan(at("OWNER_ROLE_MISMATCH"));
    expect(at("OWNER_ROLE_MISMATCH")).toBeLessThan(at("UPDATE public.x"));
    expect(at("UPDATE public.x")).toBeLessThan(at("COMMIT;"));
    expect(script).toContain(`<> '${CLUSTER}' THEN`);
    expect(ownerScript(target, "select 1;", "read")).toContain("BEGIN READ ONLY;");
  });

  it("refuses a target whose cluster id is not a number", () => {
    expect(() => ownerScript({ ...target, systemIdentifier: "" }, "select 1;")).toThrow(/REFUSING/);
    expect(() => ownerScript({ ...target, systemIdentifier: "1' or '1'='1" }, "select 1;")).toThrow(/REFUSING/);
  });
});
