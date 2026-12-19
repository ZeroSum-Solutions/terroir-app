// The live-suite guard, with no database: every refusal path and the one
// accepted shape. The guard lives in scripts/local/live-verification.mjs; the
// fixture (src/test/fixtures/pilot-fresh-env.ts) and the agent live helper call
// it before every owner statement and every Auth administrative batch.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireStackLock, lockDirFor } from "../../../scripts/db/lock.mjs";
import { DATA_DIRECTORY, OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import {
  FIXTURE_ID_BLOCK,
  RECORD_NAME,
  VERIFICATION_VARIABLE,
  assertStillVerified,
  assertVerifiedLiveEnvironment,
  clusterGuardSql,
  handedLiveVariables,
  issueVerification,
  processStartTime,
} from "../../../scripts/local/live-verification.mjs";
import { FRESH_ID_PREFIX, liveRunRequested, loadFreshRuntimeEnv } from "../fixtures/pilot-fresh-env";

const API = "http://127.0.0.1:58321";
const DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
const RUNNER = 424242;
const CLUSTER = "7400000000000000001";
const NETWORK_ID = "net-1";
const alive = (pid: number) => pid === RUNNER;
const started = (pid: number) => (pid === RUNNER ? "Sat Dec 19 07:00:00 2026" : null);
const live = { alive, started };
const CONTAINERS = Object.fromEntries(OWNED_ENDPOINTS.map(({ name, volume }) => [
  name, { id: `id-${name}`, startedAt: "2026-12-19T00:00:00Z", ...(volume ? { volume } : {}) },
]));
const OWNED = { networkId: NETWORK_ID, containers: CONTAINERS, started };

/** docker inspect as the runner saw it, optionally with one container replaced or another data volume. */
function inspectAs(replaced?: string, volume?: string, volumeAnswer?: Record<string, unknown> | null) {
  return (name: string, kind = "container") => {
    if (kind === "volume") {
      return volumeAnswer !== undefined ? volumeAnswer : {
        Name: name, Driver: "local", Options: null, Labels: { "com.supabase.cli.project": "terroir-rebuild-local" },
      };
    }
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name)!;
    return {
      Id: name === replaced ? "id-new" : `id-${name}`,
      Mounts: endpoint.volume ? [{ Type: "volume", Name: volume ?? endpoint.volume, Destination: DATA_DIRECTORY }] : [],
      Config: { Labels: { "com.supabase.cli.project": "terroir-rebuild-local" } },
      State: { Running: true, Paused: false, StartedAt: "2026-12-19T00:00:00Z" },
      NetworkSettings: {
        Networks: { "terroir-rebuild-local-loopback": { NetworkID: NETWORK_ID } },
        Ports: { [endpoint.port]: [{ HostIp: "127.0.0.1", HostPort: endpoint.hostPort }] },
      },
    };
  };
}

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "live-verification-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

/** Takes the lock as the runner pid and issues a record, exactly as the runner does. */
function verifiedRun(overrides: Partial<{ apiUrl: string; dbUrl: string }> = {}) {
  acquireStackLock({ home, command: "verify:phase test", worktree: "/repo", pid: RUNNER, signals: false });
  const nonce = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: CLUSTER, ...OWNED, ...overrides });
  return {
    HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1",
    FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, [VERIFICATION_VARIABLE]: nonce,
  } as Record<string, string>;
}

const refuse = (env: Record<string, string | undefined>) => () => assertVerifiedLiveEnvironment(env, live);

describe("handedLiveVariables", () => {
  it("is false for an ordinary run and true for the live flag or any fresh candidate variable", () => {
    expect(handedLiveVariables({ HOME: "/h", PATH: "/bin" })).toBe(false);
    expect(handedLiveVariables({ RUN_PILOT_FRESH_LIVE_TESTS: "" })).toBe(false);
    expect(handedLiveVariables({ RUN_PILOT_FRESH_LIVE_TESTS: "1" })).toBe(true);
    expect(handedLiveVariables({ RUN_PILOT_FRESH_LIVE_TESTS: "0" })).toBe(true);
    expect(handedLiveVariables({ FRESH_CANDIDATE_DB_URL: DB })).toBe(true);
    expect(handedLiveVariables({ FRESH_CANDIDATE_SERVICE_ROLE_KEY: "x" })).toBe(true);
  });
});

describe("assertVerifiedLiveEnvironment", () => {
  it("lets an ordinary run through as not live, without reading anything", () => {
    expect(assertVerifiedLiveEnvironment({ HOME: "/nonexistent" }, live)).toBe(false);
  });

  it("accepts only the env the runner verified, while the runner holds the lock, and returns its record", () => {
    const env = verifiedRun();
    expect(assertVerifiedLiveEnvironment(env, live)).toMatchObject({
      nonce: env[VERIFICATION_VARIABLE], systemIdentifier: CLUSTER, networkId: NETWORK_ID, containers: CONTAINERS,
    });
  });

  it("refuses live variables handed over without the marker", () => {
    const env = verifiedRun();
    delete env[VERIFICATION_VARIABLE];
    expect(refuse(env)).toThrow(/REFUSING: live variables without the verification marker/);
    expect(refuse({ HOME: home, FRESH_CANDIDATE_DB_URL: DB })).toThrow(/without the verification marker/);
    expect(refuse({ HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1", [VERIFICATION_VARIABLE]: "not-a-nonce" }))
      .toThrow(/without the verification marker/);
  });

  it("refuses a marker when no runner holds the lock or no record was issued", () => {
    const nonce = "a".repeat(64);
    expect(refuse({ HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1", FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, [VERIFICATION_VARIABLE]: nonce }))
      .toThrow(/no verification record/);
    acquireStackLock({ home, command: "db:bootstrap", worktree: "/repo", pid: RUNNER, signals: false });
    expect(refuse({ HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1", FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, [VERIFICATION_VARIABLE]: nonce }))
      .toThrow(/no verification record/);
  });

  it("refuses a marker that is not the one issued", () => {
    const env = verifiedRun();
    env[VERIFICATION_VARIABLE] = "b".repeat(64);
    expect(refuse(env)).toThrow(/does not match/);
  });

  it("refuses when the lock now belongs to another process", () => {
    const env = verifiedRun();
    writeFileSync(join(lockDirFor(home), "owner.json"), JSON.stringify({ pid: RUNNER + 1, command: "x", worktree: "/w", startedAt: "t" }));
    expect(() => assertVerifiedLiveEnvironment(env, { alive: () => true })).toThrow(/held by another process/);
  });

  it("refuses when the runner that issued the record is gone (a lock left by SIGKILL)", () => {
    const env = verifiedRun();
    expect(() => assertVerifiedLiveEnvironment(env, { alive: () => false })).toThrow(/runner is not running/);
  });

  it("refuses database or API URLs other than the ones the runner verified", () => {
    const other = "postgresql://postgres:postgres@127.0.0.1:58322/other";
    expect(refuse({ ...verifiedRun(), FRESH_CANDIDATE_DB_URL: other })).toThrow(/not the ones the runner verified/);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    expect(refuse({ ...verifiedRun(), FRESH_CANDIDATE_API_URL: "http://127.0.0.1:54321" })).toThrow(/not the ones the runner verified/);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    const missing = verifiedRun();
    delete missing.FRESH_CANDIDATE_DB_URL;
    expect(refuse(missing)).toThrow(/not the ones the runner verified/);
  });

  it("refuses an unreadable record or owner", () => {
    const env = verifiedRun();
    writeFileSync(join(lockDirFor(home), RECORD_NAME), "{");
    expect(refuse(env)).toThrow(/no verification record/);
  });
});

describe("issueVerification", () => {
  it("refuses to issue unless this pid holds the lock", () => {
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED })).toThrow(/does not hold the stack lock/);
    acquireStackLock({ home, command: "db:bootstrap", worktree: "/repo", pid: RUNNER + 1, signals: false });
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED })).toThrow(/does not hold the stack lock/);
  });

  it("reads one process's start time and nothing for a pid that is not running", () => {
    expect(processStartTime(process.pid)).toMatch(/\d{4}$/);
    expect(processStartTime(0)).toBeNull();
    expect(processStartTime(2 ** 22 + 12345)).toBeNull();
  });

  it("refuses to issue when the runner's start time cannot be read", () => {
    acquireStackLock({ home, command: "verify:phase", worktree: "/repo", pid: RUNNER, signals: false });
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED, started: () => null }))
      .toThrow(/start time of pid/);
  });

  it("issues a fresh 256-bit marker each time", () => {
    acquireStackLock({ home, command: "verify:phase", worktree: "/repo", pid: RUNNER, signals: false });
    const first = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED });
    const second = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  it("refuses an unusable HOME", () => {
    expect(() => issueVerification({ home: "relative", pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", ...OWNED })).toThrow(/absolute path/);
  });
});

describe("issueVerification input", () => {
  it("refuses a cluster id that is not a number and a record without container identity", () => {
    acquireStackLock({ home, command: "verify:phase", worktree: "/repo", pid: RUNNER, signals: false });
    for (const bad of ["", "abc", "1'; drop table x; --", "1 2"]) {
      expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: bad, ...OWNED }), bad).toThrow(/REFUSING/);
    }
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1", networkId: "", containers: CONTAINERS }))
      .toThrow(/container identity/);
  });
});

describe("clusterGuardSql", () => {
  it("raises inside the transaction unless the session's cluster is the verified one", () => {
    const sql = clusterGuardSql(CLUSTER);
    expect(sql).toContain("FROM pg_control_system()");
    expect(sql).toContain(`<> '${CLUSTER}' THEN`);
    expect(sql).toContain("RAISE EXCEPTION 'CLUSTER_MISMATCH");
  });

  it("refuses anything but a number, so nothing else reaches the SQL", () => {
    for (const bad of ["", "7400' or true --", "-1", "1.5", " 1"]) expect(() => clusterGuardSql(bad), bad).toThrow(/REFUSING/);
  });

  it("the fixture's id block is the one the guard modules name", () => {
    expect(FIXTURE_ID_BLOCK).toBe(FRESH_ID_PREFIX);
  });
});

describe("assertStillVerified", () => {
  // The whole record as the suite first read it, exactly as the fixture captures it.
  const captured = (env: Record<string, string>) => {
    const record = JSON.parse(readFileSync(join(lockDirFor(home), RECORD_NAME), "utf8"));
    expect(record.nonce).toBe(env[VERIFICATION_VARIABLE]);
    return record;
  };

  it("passes while the record, lock, runner and containers are unchanged", () => {
    const env = verifiedRun();
    expect(assertStillVerified(env, captured(env), { ...live, containers: true, inspect: inspectAs() })).toMatchObject({ systemIdentifier: CLUSTER });
  });

  it("refuses when the runner re-issued its record after the suite started (identity changed after issuance)", () => {
    const env = verifiedRun();
    const first = captured(env);
    const nonce = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "7400000000000000002", ...OWNED });
    expect(() => assertStillVerified({ ...env, [VERIFICATION_VARIABLE]: nonce }, first, live)).toThrow(/record changed after this suite started/);
    expect(() => assertStillVerified(env, first, live)).toThrow(/does not match/);
  });

  it("refuses when any part of the issued identity differs from what the suite captured", () => {
    const env = verifiedRun();
    for (const change of [{ issuedAt: "2000-01-01T00:00:00.000Z" }, { networkId: "net-2" }, { pidStartedAt: "other" },
      { containers: { ...CONTAINERS, [OWNED_ENDPOINTS[0].name]: { id: "id-new", startedAt: "t0" } } }]) {
      expect(() => assertStillVerified(env, { ...captured(env), ...change }, live), JSON.stringify(change))
        .toThrow(/record changed after this suite started/);
    }
  });

  it("refuses a reused pid: the lock holder's start time is not the runner's", () => {
    const env = verifiedRun();
    expect(() => assertStillVerified(env, captured(env), { alive, started: () => "Sun Dec 20 01:00:00 2026" }))
      .toThrow(/start time differs/);
    expect(() => assertVerifiedLiveEnvironment(env, { alive, started: () => null })).toThrow(/start time differs/);
  });

  it("refuses once the lock is gone, before anything is written", () => {
    const env = verifiedRun();
    const first = captured(env);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    expect(() => assertStillVerified(env, first, live)).toThrow(/no verification record under a held stack lock/);
  });

  it("refuses an administrative batch when a container was replaced or lost its binding", () => {
    const env = verifiedRun();
    const [db, kong] = OWNED_ENDPOINTS.map(({ name }) => name);
    for (const replaced of [db, kong]) {
      expect(() => assertStillVerified(env, captured(env), { ...live, containers: true, inspect: inspectAs(replaced) }))
        .toThrow(/is not the container the runner verified/);
    }
    // The same container ids on another data volume: the storage changed, so it refuses.
    const elsewhere = inspectAs(undefined, "supabase_db_another-project");
    expect(() => assertStillVerified(env, captured(env), { ...live, containers: true, inspect: elsewhere }))
      .toThrow(/does not keep \/var\/lib\/postgresql\/data on the project's volume/);
    // The same volume name, but a bind of another directory: no longer the CLI's volume.
    const rebound = inspectAs(undefined, undefined, {
      Name: "supabase_db_terroir-rebuild-local", Driver: "local", Options: { type: "none", o: "bind", device: "/srv/other-cluster" },
      Labels: { "com.supabase.cli.project": "terroir-rebuild-local" },
    });
    expect(() => assertStillVerified(env, captured(env), { ...live, containers: true, inspect: rebound }))
      .toThrow(/is not the local volume the Supabase CLI made for terroir-rebuild-local/);
    const ipv6 = (name: string, kind?: string) => {
      if (kind === "volume") return inspectAs()(name, kind);
      const container = inspectAs()(name) as { NetworkSettings: { Ports: Record<string, unknown> } };
      const [port] = Object.keys(container.NetworkSettings.Ports);
      return { ...container, NetworkSettings: { ...container.NetworkSettings, Ports: { [port]: [{ HostIp: "::1", HostPort: "58321" }] } } };
    };
    expect(() => assertStillVerified(env, captured(env), { ...live, containers: true, inspect: ipv6 }))
      .toThrow(/no longer pass the ownership check/);
  });
});

describe("the fixture's entry points", () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it("loadFreshRuntimeEnv refuses well-formed live variables handed over without the runner's marker", () => {
    vi.stubEnv("HOME", home);
    vi.stubEnv("RUN_PILOT_FRESH_LIVE_TESTS", "1");
    vi.stubEnv("FRESH_CANDIDATE_API_URL", API);
    vi.stubEnv("FRESH_CANDIDATE_DB_URL", DB);
    vi.stubEnv("FRESH_CANDIDATE_DB_OWNER_ROLE", "postgres");
    vi.stubEnv("FRESH_CANDIDATE_DB_NAME", "postgres");
    vi.stubEnv("FRESH_CANDIDATE_PUBLISHABLE_KEY", "pk");
    vi.stubEnv("FRESH_CANDIDATE_SERVICE_ROLE_KEY", "sk");
    vi.stubEnv(VERIFICATION_VARIABLE, undefined);
    expect(() => loadFreshRuntimeEnv()).toThrow(/REFUSING: live variables without the verification marker/);
  });

  it("liveRunRequested skips an ordinary run, fails an unverified one and runs a verified one", () => {
    expect(liveRunRequested({ HOME: home }, live)).toBe(false);
    expect(() => liveRunRequested({ HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1" }, live)).toThrow(/REFUSING/);
    expect(liveRunRequested(verifiedRun(), live)).toBe(true);
  });
});
