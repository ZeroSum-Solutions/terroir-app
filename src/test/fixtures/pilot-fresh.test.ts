// Pure, ungated unit tests for src/test/fixtures/pilot-fresh.ts. No network,
// no docker, no supabase — just env validation, identity-prefix disjointness
// and port-binding checks. Live behavior belongs in pilot-fresh-live.test.ts
// behind RUN_PILOT_FRESH_LIVE_TESTS=1.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FRESH_CANDIDATE,
  FRESH_ID_PREFIX,
  RESERVED_ID_PREFIXES,
  createPilotFreshFixture,
  freshId,
  isDisjointFromReserved,
  parseFreshRuntimeEnv,
} from "./pilot-fresh";
import { runOwnerSql } from "./pilot-fresh-sql";

// Only the cleanup-path tests at the bottom use these doubles: GoTrue's admin
// surface and the owner psql call. Nothing here reaches a network or a database.
const gotrue = vi.hoisted(() => ({ createUser: vi.fn(), deleteUser: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { admin: gotrue } }),
}));
vi.mock("./pilot-fresh-sql", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./pilot-fresh-sql")>()),
  runOwnerSql: vi.fn(),
}));

const VALID_ENV = {
  FRESH_CANDIDATE_API_URL: "http://127.0.0.1:58321",
  FRESH_CANDIDATE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:58322/postgres",
  FRESH_CANDIDATE_DB_OWNER_ROLE: "postgres",
  FRESH_CANDIDATE_DB_NAME: "postgres",
  FRESH_CANDIDATE_PUBLISHABLE_KEY: "publishable-key",
  FRESH_CANDIDATE_SERVICE_ROLE_KEY: "service-role-key",
} as const;

describe("parseFreshRuntimeEnv", () => {
  it("accepts a fully-specified, correctly-scoped environment", () => {
    expect(parseFreshRuntimeEnv(VALID_ENV)).toEqual({
      apiUrl: VALID_ENV.FRESH_CANDIDATE_API_URL,
      dbUrl: VALID_ENV.FRESH_CANDIDATE_DB_URL,
      dbOwnerRole: VALID_ENV.FRESH_CANDIDATE_DB_OWNER_ROLE,
      dbName: VALID_ENV.FRESH_CANDIDATE_DB_NAME,
      publishableKey: VALID_ENV.FRESH_CANDIDATE_PUBLISHABLE_KEY,
      serviceRoleKey: VALID_ENV.FRESH_CANDIDATE_SERVICE_ROLE_KEY,
    });
  });

  it("refuses localhost, IPv6 and https forms of the API and database hosts", () => {
    for (const apiUrl of ["http://localhost:58321", "http://[::1]:58321", "https://127.0.0.1:58321"]) {
      expect(() => parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_API_URL: apiUrl }), apiUrl).toThrow(/REFUSING/);
    }
    for (const host of ["localhost", "[::1]"]) {
      const dbUrl = `postgresql://postgres:postgres@${host}:58322/postgres`;
      expect(() => parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_DB_URL: dbUrl }), dbUrl).toThrow(/REFUSING/);
    }
  });

  it("accepts a non-default owner role/database name when the URL matches them", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        ...VALID_ENV,
        FRESH_CANDIDATE_DB_URL: "postgresql://fresh_owner:secret@127.0.0.1:58322/fresh_db",
        FRESH_CANDIDATE_DB_OWNER_ROLE: "fresh_owner",
        FRESH_CANDIDATE_DB_NAME: "fresh_db",
      }),
    ).not.toThrow();
  });

  it("fails closed when every env var is unset", () => {
    expect(() => parseFreshRuntimeEnv({})).toThrow(/missing required env var/i);
  });

  it("fails closed when only some env vars are unset", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        FRESH_CANDIDATE_API_URL: VALID_ENV.FRESH_CANDIDATE_API_URL,
        FRESH_CANDIDATE_DB_URL: VALID_ENV.FRESH_CANDIDATE_DB_URL,
      }),
    ).toThrow(/FRESH_CANDIDATE_PUBLISHABLE_KEY/);
  });

  it("fails closed when FRESH_CANDIDATE_DB_OWNER_ROLE or FRESH_CANDIDATE_DB_NAME is unset", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        FRESH_CANDIDATE_API_URL: VALID_ENV.FRESH_CANDIDATE_API_URL,
        FRESH_CANDIDATE_DB_URL: VALID_ENV.FRESH_CANDIDATE_DB_URL,
        FRESH_CANDIDATE_DB_NAME: VALID_ENV.FRESH_CANDIDATE_DB_NAME,
        FRESH_CANDIDATE_PUBLISHABLE_KEY: VALID_ENV.FRESH_CANDIDATE_PUBLISHABLE_KEY,
        FRESH_CANDIDATE_SERVICE_ROLE_KEY: VALID_ENV.FRESH_CANDIDATE_SERVICE_ROLE_KEY,
      }),
    ).toThrow(/FRESH_CANDIDATE_DB_OWNER_ROLE/);
  });

  it("rejects an API URL pointed at the retired fresh profile port (58421)", () => {
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_API_URL: "http://127.0.0.1:58421" }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a DB URL pointed at the retired fresh profile port (58422)", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        ...VALID_ENV,
        FRESH_CANDIDATE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:58422/postgres",
      }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a non-loopback API host", () => {
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_API_URL: "http://example.com:58321" }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a non-loopback DB host", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        ...VALID_ENV,
        FRESH_CANDIDATE_DB_URL: "postgresql://postgres:postgres@db.example.com:58322/postgres",
      }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a DB URL whose user does not match FRESH_CANDIDATE_DB_OWNER_ROLE", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        ...VALID_ENV,
        FRESH_CANDIDATE_DB_URL: "postgresql://someone_else:postgres@127.0.0.1:58322/postgres",
      }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a DB URL whose database does not match FRESH_CANDIDATE_DB_NAME", () => {
    expect(() =>
      parseFreshRuntimeEnv({
        ...VALID_ENV,
        FRESH_CANDIDATE_DB_URL: "postgresql://postgres:postgres@127.0.0.1:58322/some_other_db",
      }),
    ).toThrow(/REFUSING/);
  });

  it("rejects a malformed DB URL", () => {
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_DB_URL: "not-a-connection-string" }),
    ).toThrow(/REFUSING/);
  });

  it("rejects an empty publishable or service-role key", () => {
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_PUBLISHABLE_KEY: "" }),
    ).toThrow();
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_SERVICE_ROLE_KEY: "" }),
    ).toThrow();
  });
});

describe("isDisjointFromReserved", () => {
  it("accepts the fresh prefix itself", () => {
    expect(isDisjointFromReserved(FRESH_ID_PREFIX)).toBe(true);
  });

  it("rejects every reserved prefix verbatim", () => {
    for (const reserved of RESERVED_ID_PREFIXES) {
      expect(isDisjointFromReserved(reserved)).toBe(false);
    }
  });

  it("rejects a prefix that collides by extending a reserved one (TAP)", () => {
    expect(isDisjointFromReserved("f15380001234")).toBe(false);
  });

  it("rejects a prefix that collides by being a prefix of a reserved one (C5)", () => {
    // "f15385" is a prefix of the reserved C5 block "f1538500".
    expect(isDisjointFromReserved("f15385")).toBe(false);
  });

  it("rejects a prefix colliding with the short C7 reservation", () => {
    expect(isDisjointFromReserved("c7300000")).toBe(false);
  });

  it("accepts an unrelated, non-colliding prefix", () => {
    expect(isDisjointFromReserved("aaaa0000")).toBe(true);
  });

  it("rejects a full colliding UUID, not just a bare short prefix", () => {
    // Same shape as a real freshId() output, but built on TAP's reserved
    // block instead of FRESH_ID_PREFIX.
    expect(isDisjointFromReserved("f1538000-0000-4000-8000-000000000001")).toBe(false);
    expect(isDisjointFromReserved("f1538500-1111-4111-8111-111111111111")).toBe(false);
    expect(isDisjointFromReserved("f1539000-2222-4222-8222-222222222222")).toBe(false);
    expect(isDisjointFromReserved("c73a0000-3333-4333-8333-333333333333")).toBe(false);
  });

  it("accepts a full non-colliding UUID built on FRESH_ID_PREFIX", () => {
    expect(isDisjointFromReserved("f153a000-0000-4000-8000-000000000001")).toBe(true);
  });
});

// Every label the live fixture actually derives an id for (see
// createPilotFreshFixture in ./pilot-fresh: group/business/venue/actor/grant
// entries for every PilotFreshActorName), so this exercises the real id
// surface rather than a hand-picked sample.
const FIXTURE_ID_LABELS = [
  "group",
  "producer-foucault",
  "wine-clos-rougeard",
  "release-clos-rougeard-2019",
  "package-clos-rougeard-2019-750",
  "approval-clos-rougeard-2019-750",
  "business-a",
  "business-b",
  "venue-a1",
  "venue-a2",
  "venue-b1",
  "actor-a1",
  "actor-a1Cost",
  "actor-a2",
  "actor-b1",
  "actor-revoked",
  "actor-noGrant",
  "actor-agent",
  "grant-a1",
  "grant-a1cost",
  "grant-a2",
  "grant-b1",
  "grant-revoked",
  "grant-agent",
] as const;

describe("fresh identity prefix and derivation", () => {
  it("documents exactly the four reserved prefixes named in this session", () => {
    expect(RESERVED_ID_PREFIXES).toEqual(["f1538000", "f1538500", "f1539000", "c73"]);
  });

  it("derives every real fixture id starting with FRESH_ID_PREFIX and disjoint from every reserved prefix", () => {
    const runId = "test-run-1";
    const ids = FIXTURE_ID_LABELS.map((label) => freshId(runId, label));
    for (const id of ids) {
      expect(id.startsWith(`${FRESH_ID_PREFIX}-`)).toBe(true);
      // Whole-id check, not just the leading block: a reserved prefix must
      // not be a startsWith() match anywhere the fixture would compare ids.
      for (const reserved of RESERVED_ID_PREFIXES) {
        expect(id.startsWith(reserved)).toBe(false);
      }
      expect(isDisjointFromReserved(id.split("-")[0])).toBe(true);
    }
    // No two labels collide with each other either.
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("derives distinct ids for distinct labels within the same run", () => {
    const runId = "test-run-2";
    const a = freshId(runId, "venue-a1");
    const b = freshId(runId, "venue-a2");
    expect(a).not.toBe(b);
  });

  it("derives distinct ids for the same label across distinct runs", () => {
    const a = freshId("run-a", "group");
    const b = freshId("run-b", "group");
    expect(a).not.toBe(b);
  });
});

describe("fresh port binding", () => {
  it("binds only to the bootstrapped stack: 58321 (API) and 58322 (Postgres)", () => {
    expect(FRESH_CANDIDATE.project).toBe("terroir-rebuild-local");
    expect(FRESH_CANDIDATE.apiPort).toBe(58321);
    expect(FRESH_CANDIDATE.dbPort).toBe(58322);
    expect(FRESH_CANDIDATE.ports).toEqual([58321, 58322]);
  });

  it("refuses the retired 58421/58422 fresh profile", () => {
    expect(FRESH_CANDIDATE.ports).not.toContain(58421);
    expect(FRESH_CANDIDATE.ports).not.toContain(58422);
    expect(() =>
      parseFreshRuntimeEnv({ ...VALID_ENV, FRESH_CANDIDATE_API_URL: "http://127.0.0.1:58421" }),
    ).toThrow(/REFUSING/);
  });
});

describe("fixture cleanup paths", () => {
  const ownerSql = vi.mocked(runOwnerSql);
  const userId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
  const sqlRuns = () => ownerSql.mock.calls.map(([, , sql]) => sql);
  const isSignupCleanup = (sql: string) => sql.startsWith("CREATE TEMP TABLE pilot_fresh_signup_restaurants");

  beforeEach(() => {
    for (const [key, value] of Object.entries(VALID_ENV)) vi.stubEnv(key, value);
    let created = 0;
    gotrue.createUser.mockImplementation(async () => {
      created += 1;
      return { data: { user: { id: userId(created) } }, error: null };
    });
    gotrue.deleteUser.mockResolvedValue({ error: null });
    ownerSql.mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  it("removes every signup's restaurant rows in their own transaction before the scope rows and the users", async () => {
    const fixture = await createPilotFreshFixture();
    ownerSql.mockClear();
    await expect(fixture.cleanup()).resolves.toEqual({ kind: "removed" });
    const [signup, scope] = sqlRuns();
    expect(sqlRuns()).toHaveLength(2);
    expect(isSignupCleanup(signup)).toBe(true);
    for (let n = 1; n <= 7; n += 1) expect(signup).toContain(`'${userId(n)}'::uuid`);
    expect(signup).toContain(`'Pilot Fresh ${fixture.runId} a1Cost'`);
    expect(scope).toContain("DELETE FROM public.scope_grants");
    expect(gotrue.deleteUser).toHaveBeenCalledTimes(7);
    expect(gotrue.createUser).toHaveBeenCalledWith(expect.objectContaining({
      user_metadata: { restaurant_name: `Pilot Fresh ${fixture.runId} a1` },
    }));
  });

  it("still removes the signup rows when the ledger is retained, and keeps the users", async () => {
    const fixture = await createPilotFreshFixture();
    ownerSql.mockClear();
    ownerSql.mockImplementation((_url, _role, sql) => {
      if (!isSignupCleanup(sql)) throw new Error("FRESH_LEDGER_RETAINED: rows stay: receipts=1");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(fixture.cleanup()).resolves.toMatchObject({ kind: "retained" });
    expect(isSignupCleanup(sqlRuns()[0])).toBe(true);
    expect(gotrue.deleteUser).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("attempts every Auth deletion and names each one that failed, thrown or returned", async () => {
    const fixture = await createPilotFreshFixture();
    gotrue.deleteUser
      .mockResolvedValueOnce({ error: { message: "nope" } })
      .mockRejectedValueOnce(new Error("socket"));
    await expect(fixture.cleanup()).rejects.toThrow(/Auth user\(s\) "a1", "a1Cost"; details redacted/);
    expect(gotrue.deleteUser).toHaveBeenCalledTimes(7);
  });

  it("keeps the users when their signup rows could not be removed, and says so", async () => {
    const fixture = await createPilotFreshFixture();
    ownerSql.mockImplementation((_url, _role, sql) => {
      if (isSignupCleanup(sql)) throw new Error("FRESH_SIGNUP_CLEANUP_INCOMPLETE: 1 signup row(s)");
    });
    await expect(fixture.cleanup()).rejects.toThrow(/could not remove this run's signup rows/);
    expect(gotrue.deleteUser).not.toHaveBeenCalled();
  });

  it("after a part-way setup failure, removes only the users created so far and their signup rows", async () => {
    gotrue.createUser
      .mockResolvedValueOnce({ data: { user: { id: userId(1) } }, error: null })
      .mockResolvedValueOnce({ data: { user: { id: userId(2) } }, error: null })
      .mockResolvedValueOnce({ data: { user: null }, error: { message: "boom" } });
    await expect(createPilotFreshFixture()).rejects.toThrow(/^Fresh pilot fixture Auth creation failed; details redacted\.$/);
    const [signup] = sqlRuns();
    expect(sqlRuns()).toHaveLength(1);
    expect(isSignupCleanup(signup)).toBe(true);
    expect(signup).toContain(`'${userId(1)}'::uuid`);
    expect(signup).toContain(`'${userId(2)}'::uuid`);
    expect(signup).not.toContain(`'${userId(3)}'`);
    expect(gotrue.deleteUser.mock.calls).toEqual([[userId(1)], [userId(2)]]);
  });

  it("after a failed provisioning transaction, cleans all seven signups and surfaces an Auth deletion error next to the setup error", async () => {
    ownerSql.mockImplementationOnce(() => { throw new Error("provisioning failed"); });
    gotrue.deleteUser.mockResolvedValueOnce({ error: { message: "nope" } });
    const failure = createPilotFreshFixture();
    await expect(failure).rejects.toThrow(
      /^provisioning failed Cleanup after the failed setup also failed: Auth user\(s\) "a1" were not deleted\.$/,
    );
    expect(isSignupCleanup(sqlRuns()[1])).toBe(true);
    expect(gotrue.deleteUser).toHaveBeenCalledTimes(7);
  });

  it("after a part-way setup failure, keeps the users when their signup rows could not be removed", async () => {
    ownerSql
      .mockImplementationOnce(() => { throw new Error("provisioning failed"); })
      .mockImplementationOnce(() => { throw new Error("FRESH_SIGNUP_CLEANUP_INCOMPLETE"); });
    await expect(createPilotFreshFixture()).rejects.toThrow(/signup rows were not removed \(FRESH_SIGNUP_CLEANUP_INCOMPLETE\)/);
    expect(gotrue.deleteUser).not.toHaveBeenCalled();
  });
});
