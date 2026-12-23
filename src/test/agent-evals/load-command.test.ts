// @vitest-environment node
// scripts/local/load-large-venue.mts with no database: its arguments, what it refuses
// and its cleanup. The run itself needs the local stack.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { runBounded } from "../bounded-child";
import { loadFreshRuntimeEnv, ownerTargetFor } from "../fixtures/pilot-fresh-env";
import { acquireStackLock } from "../../../scripts/db/lock.mjs";
import { CANDIDATE, REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { assertLoadTarget, assertNewFile, parseLoadArgs, thenCleanUp } from "../../../scripts/local/load-large-venue.mjs";
import { issueVerification } from "../../../scripts/local/live-verification.mjs";
import { e2eEnvironment } from "../../../scripts/local/verify-phase.mjs";

describe("the arguments", () => {
  it("are one action, with bounded numbers", () => {
    expect(parseLoadArgs(["run"])).toEqual({ action: "run", size: "full", workers: 4, rounds: 30, out: "test-results/load-large-venue.json", record: null, compare: null });
    expect(parseLoadArgs(["run", "--size", "trial", "--workers", "2", "--rounds", "5"])).toMatchObject({ size: "trial", workers: 2, rounds: 5 });
    expect(parseLoadArgs(["cleanup"])).toEqual({ action: "cleanup" });
    for (const argv of [[], ["seed"], ["run", "cleanup"], ["run", "--workers", "0"], ["run", "--workers", "17"], ["run", "--rounds", "4"], ["run", "--rounds", "1e2"],
      ["run", "--size", "huge"], ["run", "--record", "a", "--compare", "b"], ["run", "--url", "http://127.0.0.1:58321"], ["cleanup", "--size", "full"]]) expect(() => parseLoadArgs(argv), argv.join(" ")).toThrow(/^usage/);
    expect(() => parseLoadArgs(["run", "--size", "trial", "--record", "a"])).toThrow("only a full-size run");
  });

  it("never write the report over the recorded limits", () => {
    for (const option of ["--record", "--compare"]) expect(() => parseLoadArgs(["run", option, "limits.json", "--out", "./x/../limits.json"])).toThrow("cannot be the same file");
  });

  it("refuse a limits file that is already there", () => {
    const home = mkdtempSync(join(tmpdir(), "load-large-venue-")), path = join(home, "limits.json");
    try {
      expect(() => assertNewFile(path)).not.toThrow();
      writeFileSync(path, "{}");
      expect(() => assertNewFile(path)).toThrow("limits are never overwritten");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("the target", () => {
  const local = { NEXT_PUBLIC_SUPABASE_URL: CANDIDATE.api, FRESH_CANDIDATE_API_URL: CANDIDATE.api, FRESH_CANDIDATE_DB_URL: CANDIDATE.db };

  it("is the local stack", () => { expect(() => assertLoadTarget(local)).not.toThrow(); });

  it.each([
    "http://127.0.0.1.attacker.example:58321", "http://localhost.attacker.example:58321", "http://127.0.0.1:54321", "https://project.supabase.co", "",
  ])("is never the API %s", (url) => {
    expect(() => assertLoadTarget({ ...local, NEXT_PUBLIC_SUPABASE_URL: url })).toThrow(/REFUSING/);
    expect(() => assertLoadTarget({ ...local, FRESH_CANDIDATE_API_URL: url })).toThrow(/REFUSING/);
  });

  it("is never another database", () => {
    for (const url of [CANDIDATE.db.replace("58322", "54322"), CANDIDATE.db.replace("127.0.0.1", "db.example.test"), ""]) {
      expect(() => assertLoadTarget({ ...local, FRESH_CANDIDATE_DB_URL: url })).toThrow(/REFUSING/);
    }
  });

  // The other launchers hand the verified stack to a child; this one holds the lock and
  // makes the guarded calls itself, so the record it issues must verify in its own process.
  it("is verified by the record this same process issued under its own lock, and by no other", () => {
    const home = mkdtempSync(join(tmpdir(), "load-large-venue-"));
    const release = acquireStackLock({ home, command: "test", worktree: REPO_ROOT, signals: false });
    try {
      const marker = issueVerification({ home, apiUrl: CANDIDATE.api, dbUrl: CANDIDATE.db, systemIdentifier: "7400000000000000001", networkId: "network", containers: {} });
      const env = e2eEnvironment({ PUBLISHABLE_KEY: "synthetic-publishable", SERVICE_ROLE_KEY: "synthetic-service-role" }, { HOME: home } as unknown as NodeJS.ProcessEnv, marker) as Record<string, string | undefined>;
      expect(() => assertLoadTarget(env)).not.toThrow();
      const runtime = loadFreshRuntimeEnv({ env });
      expect(ownerTargetFor(runtime, { env })).toMatchObject({ dbUrl: CANDIDATE.db, systemIdentifier: "7400000000000000001" });
      expect(() => loadFreshRuntimeEnv({ env: { ...env, TERROIR_LIVE_VERIFICATION: "0".repeat(64) } })).toThrow(/REFUSING/);
    } finally {
      release();
      rmSync(home, { recursive: true, force: true });
    }
  });

  // The process is refused on its environment, before the stack lock or any request.
  it("stops the command itself when the environment points anywhere else", () => {
    const result = runBounded(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/local/load-large-venue.mts"), "run"], 20_000, {
      cwd: REPO_ROOT, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co" } as unknown as NodeJS.ProcessEnv,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/REFUSING/);
    expect(result.stdout).toBe("");
  }, 60_000);

  // `pnpm exec` adds variables the guard refuses, so the documented command starts node itself.
  it("starts through candidate-env.sh as documented, and stops on a bad argument before it needs the stack", () => {
    const result = runBounded("bash", ["scripts/local/candidate-env.sh", "node", "--import", "tsx", "scripts/local/load-large-venue.mts", "run", "--size", "huge"], 20_000, { cwd: REPO_ROOT });
    expect(result.stderr).toMatch(/^usage/m);
    expect(result.status).toBe(2);
  }, 60_000);
});

describe("the end of a run", () => {
  it("always cleans up, and keeps the first failure", async () => {
    const clean = vi.fn(async () => undefined);
    expect(await thenCleanUp(async () => 7, clean)).toBe(7);
    await expect(thenCleanUp(async () => { throw new Error("seed failed"); }, clean)).rejects.toThrow("seed failed");
    expect(clean).toHaveBeenCalledTimes(2);
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(thenCleanUp(async () => { throw new Error("seed failed"); }, async () => { throw new Error("still open"); })).rejects.toThrow("seed failed");
    expect(said).toHaveBeenCalledWith("cleanup failed too: still open. Run the cleanup action.");
    said.mockRestore();
    await expect(thenCleanUp(async () => 7, async () => { throw new Error("still open"); })).rejects.toThrow("still open");
  });
});
