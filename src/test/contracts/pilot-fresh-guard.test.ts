// The shared live fixture's guards, with no database: every owner statement and
// every Auth administrative batch re-checks the runner's record first, and each
// owner statement carries the cluster check inside its own transaction. psql and
// the Auth admin client are replaced by recorders, so a refusal is proven by what
// was NOT called.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { acquireStackLock, lockDirFor } from "../../../scripts/db/lock.mjs";
import { OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import { VERIFICATION_VARIABLE, issueVerification } from "../../../scripts/local/live-verification.mjs";
import { cleanupPilotFreshRun, createPilotFreshFixture, type PilotFreshDeps } from "../fixtures/pilot-fresh";
import { ownerScript, type OwnerTarget } from "../fixtures/pilot-fresh-sql";

const API = "http://127.0.0.1:58321";
const DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
const RUNNER = 424243;
const CLUSTER = "7400000000000000001";
const alive = (pid: number) => pid === RUNNER;
const started = (pid: number) => (pid === RUNNER ? "Sat Dec 19 07:00:00 2026" : null);
const CONTAINERS = Object.fromEntries(OWNED_ENDPOINTS.map(({ name }) => [name, { id: `id-${name}`, startedAt: "t0" }]));

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "pilot-fresh-guard-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

function inspectAs(ids: Record<string, string> = {}) {
  return (name: string) => {
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name)!;
    return {
      Id: ids[name] ?? `id-${name}`,
      Config: { Labels: { "com.supabase.cli.project": "terroir-rebuild-local" } },
      State: { Running: true, Paused: false, StartedAt: "t0" },
      NetworkSettings: {
        Networks: { "terroir-rebuild-local-loopback": { NetworkID: "net-1" } },
        Ports: { [endpoint.port]: [{ HostIp: "127.0.0.1", HostPort: endpoint.hostPort }] },
      },
    };
  };
}

function issue(systemIdentifier = CLUSTER) {
  return issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier, networkId: "net-1", containers: CONTAINERS, started });
}

/** The runner's lock and record, the live env, and recording fakes for psql and the Auth admin API. */
function verifiedHarness() {
  acquireStackLock({ home, command: "verify:phase test", worktree: "/repo", pid: RUNNER, signals: false });
  const env: Record<string, string> = {
    HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1", [VERIFICATION_VARIABLE]: issue(),
    FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, FRESH_CANDIDATE_DB_OWNER_ROLE: "postgres",
    FRESH_CANDIDATE_DB_NAME: "postgres", FRESH_CANDIDATE_PUBLISHABLE_KEY: "pk", FRESH_CANDIDATE_SERVICE_ROLE_KEY: "sk",
  };
  const calls = { sql: [] as OwnerTarget[], created: 0, deleted: [] as string[] };
  const inspect = { current: inspectAs() };
  const deps: PilotFreshDeps = {
    guard: { env, alive, started, inspect: (name) => inspect.current(name) },
    runSql: (target) => { calls.sql.push(target); },
    admin: () => ({
      createUser: async () => {
        calls.created += 1;
        return { data: { user: { id: `00000000-0000-4000-8000-${String(calls.created).padStart(12, "0")}` } }, error: null } as never;
      },
      deleteUser: async (id: string) => { calls.deleted.push(id); return { data: { user: null }, error: null } as never; },
    }),
  };
  return { env, calls, deps, inspect };
}

describe("the fixture's guarded operations", () => {
  it("provisions through owner statements bound to the verified cluster", async () => {
    const { calls, deps } = verifiedHarness();
    const fixture = await createPilotFreshFixture(deps);
    expect(calls.created).toBe(7);
    expect(calls.sql).toEqual([{ dbUrl: DB, ownerRole: "postgres", systemIdentifier: CLUSTER }]);
    expect(fixture.verification()).toMatchObject({ nonce: deps.guard!.env![VERIFICATION_VARIABLE], systemIdentifier: CLUSTER });
    expect(await fixture.cleanup()).toEqual({ kind: "removed" });
    expect(calls.deleted).toHaveLength(7);
  });

  it("refuses cleanup once the lock is lost: no owner statement and no Auth deletion run", async () => {
    const { calls, deps } = verifiedHarness();
    const fixture = await createPilotFreshFixture(deps);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(fixture.cleanup()).rejects.toThrow(/REFUSING: no verification record under a held stack lock/);
    await expect(fixture.revoke("revoked")).rejects.toThrow(/REFUSING/);
    expect(calls.sql).toHaveLength(1);
    expect(calls.deleted).toEqual([]);
  });

  it("refuses once the runner's record changed after the fixture was created (identity changed after issuance)", async () => {
    const { calls, deps } = verifiedHarness();
    const fixture = await createPilotFreshFixture(deps);
    const env = deps.guard!.env!;
    env[VERIFICATION_VARIABLE] = issue("7400000000000000002");
    await expect(fixture.revoke("revoked")).rejects.toThrow(/record changed after this suite started/);
    await expect(fixture.cleanup()).rejects.toThrow(/record changed after this suite started/);
    expect(calls.sql).toHaveLength(1);
    expect(calls.deleted).toEqual([]);
  });

  it("refuses the Auth deletions when a container was replaced after the runner inspected it", async () => {
    const { calls, deps, inspect } = verifiedHarness();
    const fixture = await createPilotFreshFixture(deps);
    inspect.current = inspectAs({ [OWNED_ENDPOINTS[1].name]: "id-replaced" });
    await expect(fixture.cleanup()).rejects.toThrow(/is not the container the runner verified/);
    expect(calls.deleted).toEqual([]);
  });

  it("creates no Auth user when a container was replaced before provisioning", async () => {
    const { calls, deps, inspect } = verifiedHarness();
    inspect.current = inspectAs({ [OWNED_ENDPOINTS[0].name]: "id-replaced" });
    await expect(createPilotFreshFixture(deps)).rejects.toThrow(/is not the container the runner verified/);
    expect(calls.created).toBe(0);
    expect(calls.sql).toEqual([]);
  });

  it("cleans up a persisted run record under the same guards", async () => {
    const { calls, deps } = verifiedHarness();
    const record = (await createPilotFreshFixture(deps)).record();
    expect(JSON.stringify(record)).not.toMatch(/password|Terroir1-/);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    await expect(cleanupPilotFreshRun(record, deps)).rejects.toThrow(/REFUSING/);
    expect(calls.deleted).toEqual([]);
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
