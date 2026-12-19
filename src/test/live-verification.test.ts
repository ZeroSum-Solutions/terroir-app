// The live-suite guard, with no database: every refusal path and the one
// accepted shape. The guard lives in scripts/local/live-verification.mjs; the
// fixture (src/test/fixtures/pilot-fresh-env.ts) and the agent live helper call
// it before any synthetic row is written.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireStackLock, lockDirFor } from "../../scripts/db/lock.mjs";
import {
  FIXTURE_ID_BLOCK,
  RECORD_NAME,
  VERIFICATION_VARIABLE,
  assertVerifiedLiveEnvironment,
  handedLiveVariables,
  issueVerification,
  liveRepairSql,
  parseRepairCounts,
} from "../../scripts/local/live-verification.mjs";

import { FRESH_ID_PREFIX, liveRunRequested, loadFreshRuntimeEnv } from "./fixtures/pilot-fresh-env";

const API = "http://127.0.0.1:58321";
const DB = "postgresql://postgres:postgres@127.0.0.1:58322/postgres";
const RUNNER = 424242;
const alive = (pid: number) => pid === RUNNER;

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), "live-verification-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

/** Takes the lock as the runner pid and issues a record, exactly as the runner does. */
function verifiedRun(overrides: Partial<{ apiUrl: string; dbUrl: string }> = {}) {
  acquireStackLock({ home, command: "verify:phase test", worktree: "/repo", pid: RUNNER, signals: false });
  const nonce = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "7400000000000000001", ...overrides });
  return {
    HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1",
    FRESH_CANDIDATE_API_URL: API, FRESH_CANDIDATE_DB_URL: DB, [VERIFICATION_VARIABLE]: nonce,
  } as Record<string, string>;
}

const refuse = (env: Record<string, string | undefined>) => () => assertVerifiedLiveEnvironment(env, { alive });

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
    expect(assertVerifiedLiveEnvironment({ HOME: "/nonexistent" }, { alive })).toBe(false);
  });

  it("accepts only the env the runner verified, while the runner holds the lock", () => {
    expect(assertVerifiedLiveEnvironment(verifiedRun(), { alive })).toBe(true);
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
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1" })).toThrow(/does not hold the stack lock/);
    acquireStackLock({ home, command: "db:bootstrap", worktree: "/repo", pid: RUNNER + 1, signals: false });
    expect(() => issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1" })).toThrow(/does not hold the stack lock/);
  });

  it("issues a fresh 256-bit marker each time", () => {
    acquireStackLock({ home, command: "verify:phase", worktree: "/repo", pid: RUNNER, signals: false });
    const first = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1" });
    const second = issueVerification({ home, pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1" });
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  it("refuses an unusable HOME", () => {
    expect(() => issueVerification({ home: "relative", pid: RUNNER, apiUrl: API, dbUrl: DB, systemIdentifier: "1" })).toThrow(/absolute path/);
  });
});

describe("liveRepairSql", () => {
  it("restores only switched-off places and service/count flags on venue grants inside the fixture's id block", () => {
    const sql = liveRepairSql("f153a000");
    expect(sql).toContain("update public.custody_locations set active = true");
    expect(sql).toContain("venue_id::text like 'f153a000-%'");
    expect(sql).toContain("update public.scope_grants set can_service = false, can_count = false");
    expect(sql).toContain("scope_kind = 'venue' and id::text like 'f153a000-%'");
    expect(sql).not.toMatch(/delete|truncate|drop/i);
  });

  it("targets the fixture's own id block", () => {
    expect(FIXTURE_ID_BLOCK).toBe(FRESH_ID_PREFIX);
  });

  it("refuses any prefix that is not one eight-hex-digit block", () => {
    for (const bad of ["", "f153a00", "f153a000%", "f153a000' or true --", "F153A000", "%"]) {
      expect(() => liveRepairSql(bad), bad).toThrow(/REFUSING/);
    }
  });

  it("reads the two repaired counts and refuses anything else", () => {
    expect(parseRepairCounts("0|0")).toEqual({ places: 0, grants: 0 });
    expect(parseRepairCounts("2|1\n")).toEqual({ places: 2, grants: 1 });
    expect(() => parseRepairCounts("")).toThrow(/unexpected/);
    expect(() => parseRepairCounts("1")).toThrow(/unexpected/);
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
    expect(liveRunRequested({ HOME: home }, { alive })).toBe(false);
    expect(() => liveRunRequested({ HOME: home, RUN_PILOT_FRESH_LIVE_TESTS: "1" }, { alive })).toThrow(/REFUSING/);
    expect(liveRunRequested(verifiedRun(), { alive })).toBe(true);
  });
});
