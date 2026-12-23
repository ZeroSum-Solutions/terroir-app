// @vitest-environment node
// scripts/local/load-large-venue.ts with no database: its arguments, what it refuses
// and its cleanup. The run itself needs the local stack.
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { runBounded } from "../bounded-child";
import { CANDIDATE, REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { assertLoadTarget, parseLoadArgs, thenCleanUp } from "../../../scripts/local/load-large-venue";

describe("the arguments", () => {
  it("are one action, with bounded numbers", () => {
    expect(parseLoadArgs(["run"])).toEqual({ action: "run", size: "full", workers: 4, rounds: 30, out: "test-results/load-large-venue.json", record: null, compare: null });
    expect(parseLoadArgs(["run", "--size", "trial", "--workers", "2", "--rounds", "5"])).toMatchObject({ size: "trial", workers: 2, rounds: 5 });
    expect(parseLoadArgs(["cleanup"])).toEqual({ action: "cleanup" });
    for (const argv of [[], ["seed"], ["run", "cleanup"], ["run", "--workers", "0"], ["run", "--workers", "17"], ["run", "--rounds", "4"], ["run", "--rounds", "1e2"],
      ["run", "--size", "huge"], ["run", "--record", "a", "--compare", "b"], ["run", "--url", "http://127.0.0.1:58321"], ["cleanup", "--size", "full"]]) expect(() => parseLoadArgs(argv), argv.join(" ")).toThrow(/^usage/);
    expect(() => parseLoadArgs(["run", "--size", "trial", "--record", "a"])).toThrow("only a full-size run");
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

  // The process is refused on its environment, before the stack lock or any request.
  it("stops the command itself when the environment points anywhere else", () => {
    const result = runBounded(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/local/load-large-venue.ts"), "run"], 20_000, {
      cwd: REPO_ROOT, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co" } as unknown as NodeJS.ProcessEnv,
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/REFUSING/);
    expect(result.stdout).toBe("");
  }, 60_000);

  // `pnpm exec` adds variables the guard refuses, so the documented command starts node itself.
  it("starts through candidate-env.sh as documented, and stops on a bad argument before it needs the stack", () => {
    const result = runBounded("bash", ["scripts/local/candidate-env.sh", "node", "--import", "tsx", "scripts/local/load-large-venue.ts", "run", "--size", "huge"], 20_000, { cwd: REPO_ROOT });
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
