import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { lockDirFor } from "../../../scripts/db/lock.mjs";
import { OWNED_ENDPOINTS } from "../../../scripts/db/stack.mjs";
import {
  assertLiveDbTargetIsLocal,
  isLoopbackDbUrl,
} from "../live-db-target";
import { API, alive, inspectAs, started, verifiedRun } from "./verified-run.harness";

const repoRoot = path.resolve(__dirname, "../../..");

let home: string;
beforeEach(() => { home = mkdtempSync(path.join(tmpdir(), "live-db-target-")); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });

describe("live-DB target guard", () => {
  test("accepts only the candidate API, and only inside a verified run", () => {
    expect(isLoopbackDbUrl(API)).toBe(true);
    const { guard } = verifiedRun(home);
    expect(() => assertLiveDbTargetIsLocal(API, guard)).not.toThrow();
  });

  test("refuses the candidate API without the runner's marker, lock and cluster evidence", () => {
    // An ordinary environment that holds a service-role key: no marker, no lock.
    const bare = { HOME: home, NEXT_PUBLIC_SUPABASE_URL: API, SUPABASE_SERVICE_ROLE_KEY: "sk" };
    expect(() => assertLiveDbTargetIsLocal(API, { env: bare, alive, started })).toThrow(/outside a verified run[\s\S]*No verification marker/);
    // A marker with the lock gone.
    const run = verifiedRun(home);
    rmSync(lockDirFor(home), { recursive: true, force: true });
    expect(() => assertLiveDbTargetIsLocal(API, run.guard)).toThrow(/outside a verified run[\s\S]*no verification record/);
  });

  test("refuses when a container is not the one the runner verified, or the lock holder is a reused pid", () => {
    const run = verifiedRun(home);
    run.inspect.current = inspectAs({ [OWNED_ENDPOINTS[0].name]: "id-replaced" });
    expect(() => assertLiveDbTargetIsLocal(API, run.guard)).toThrow(/is not the container the runner verified/);
    run.inspect.current = inspectAs();
    expect(() => assertLiveDbTargetIsLocal(API, { ...run.guard, started: () => "another start" })).toThrow(/start time differs/);
  });

  test("refuses old local ports and URL credentials, paths or query overrides", () => {
    for (const url of ["http://127.0.0.1:57321", "http://localhost:54321", "http://localhost:58321", "http://[::1]:58321", "https://localhost:58321", "http://localhost:58321/rest/v1", "http://localhost:58321?host=remote", "http://user:secret@localhost:58321"]) {
      expect(isLoopbackDbUrl(url)).toBe(false);
      expect(() => assertLiveDbTargetIsLocal(url)).toThrow(/non-candidate/i);
    }
  });

  test("refuses the production Supabase project", () => {
    expect(() =>
      assertLiveDbTargetIsLocal("https://qcfmwphlaekfkqwkfyth.supabase.co"),
    ).toThrow(/non-candidate/i);
  });

  test("refuses an unknown remote host it has never been told about", () => {
    // Allow-list, not deny-list: the guard must refuse hosts nobody enumerated.
    expect(() =>
      assertLiveDbTargetIsLocal("https://some-new-project.supabase.co"),
    ).toThrow(/non-candidate/i);
    expect(isLoopbackDbUrl("https://db.internal.example")).toBe(false);
  });

  test("is not fooled by a loopback address outside the host", () => {
    // A substring check would pass all three of these.
    for (const url of [
      "https://evil.test/?redirect=127.0.0.1",
      "https://127.0.0.1.evil.test",
      "https://user:127.0.0.1@evil.test",
    ]) {
      expect(isLoopbackDbUrl(url), url).toBe(false);
      expect(() => assertLiveDbTargetIsLocal(url), url).toThrow(/non-candidate/i);
    }
  });

  test("refuses a malformed URL rather than assuming it is safe", () => {
    for (const url of ["", "not-a-url", "127.0.0.1:57321"]) {
      expect(isLoopbackDbUrl(url), url).toBe(false);
    }
  });

  test("the error explains the danger and the fix", () => {
    let message = "";
    try {
      assertLiveDbTargetIsLocal("https://qcfmwphlaekfkqwkfyth.supabase.co");
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toMatch(/service-role/i);
    expect(message).toMatch(/NEXT_PUBLIC_SUPABASE_URL/);
  });

  // The guard is only worth having if every privileged suite actually calls it.
  // This is the load-bearing half: a live suite added later without the guard
  // fails here rather than silently inheriting the old, unguarded behaviour.
  test("the privileged-suite predicate sees every way of reading a service-role key", () => {
    for (const source of [
      "const k = process.env.SUPABASE_SERVICE_ROLE_KEY;",
      'const k = process.env["SUPABASE_SERVICE_ROLE_KEY"];',
      "const k = process.env['FRESH_CANDIDATE_SERVICE_ROLE_KEY'];",
      "const { SUPABASE_SERVICE_ROLE_KEY: k } = process.env;",
      "const env = process.env;\nconst k = env.SUPABASE_SERVICE_ROLE_KEY;",
      'import { createPilotFixture } from "./pilot";',
      'import { createPilotFixture } from "@/test/fixtures/pilot";',
      'import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";',
      'import { runLive } from "./live.test-helper";',
    ]) expect(isPrivileged(source), source).toBe(true);
    for (const source of [
      'vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-secret");',
      "// SUPABASE_SERVICE_ROLE_KEY is never read here",
      'import { pilotTypes } from "./pilot-types";',
    ]) expect(isPrivileged(source), source).toBe(false);
  });

  test("every privileged test suite goes through a guarded entry", () => {
    const files = testFiles();
    expect(files.length).toBeGreaterThan(50);
    const privileged = files.filter((file) => isPrivileged(readFileSync(file, "utf8")));
    // A suite that reads a key itself must call the shared entry. One that only
    // imports a shared fixture is guarded inside that fixture (next test).
    const unguarded = privileged
      .filter((file) => { const source = readFileSync(file, "utf8"); return readsKey(source) && !KEY_ENTRY.test(source); })
      .map((file) => path.relative(repoRoot, file));
    // Sanity: the predicate must select the live suites, or the check passes vacuously.
    expect(privileged.length).toBeGreaterThanOrEqual(25);
    expect(unguarded, "privileged suites missing a guarded entry").toEqual([]);
  });

  test("each shared privileged fixture calls the verified-run guard before it builds a client", () => {
    const guarded: Record<string, RegExp> = {
      "src/test/fixtures/pilot.ts": /function loadRuntime\(\)[^\n]*\n\s*assertLiveDbTargetIsLocal\(CANDIDATE\.api\);/,
      "src/test/fixtures/pilot-fresh-env.ts": /assertVerifiedLiveEnvironment\(env, processChecks\(options\)\)/,
      "src/test/fixtures/pilot-fresh-guarded.ts": /loadFreshRuntimeEnv\(deps\.guard\)/,
      "src/adapters/agents/context/live.test-helper.ts": /export const runLive = liveRunRequested\(\);/,
    };
    for (const [file, pattern] of Object.entries(guarded)) {
      expect(readFileSync(path.join(repoRoot, file), "utf8"), file).toMatch(pattern);
    }
  });
});

// Reads a service-role key from the environment in any spelling, or imports a
// shared fixture that holds one. vi.stubEnv calls and comments do not count:
// those suites stub a fake key and never reach a database.
const READS_KEY = [
  /process\.env\.[A-Z0-9_]*SERVICE_ROLE_KEY\b/,
  /process\.env\[\s*["'`][A-Z0-9_]*SERVICE_ROLE_KEY["'`]\s*\]/,
  /\{[^}]*\b[A-Z0-9_]*SERVICE_ROLE_KEY\b[^}]*\}\s*=\s*process\.env\b/,
  /\benv\.[A-Z0-9_]*SERVICE_ROLE_KEY\b/,
];
const PRIVILEGED_IMPORT = /from\s+["'](?:\.\/|@\/test\/fixtures\/|\.\.\/fixtures\/)(?:pilot|pilot-fresh|live\.test-helper)["']/;

const KEY_ENTRY = /\bassertLiveDbTargetIsLocal\(/;

function code(source: string): string {
  return source.split("\n").filter((line) => !/^\s*\/\//.test(line) && !/vi\.stubEnv\(/.test(line)).join("\n");
}

function readsKey(source: string): boolean {
  return READS_KEY.some((pattern) => pattern.test(code(source)));
}

function isPrivileged(source: string): boolean {
  return readsKey(source) || PRIVILEGED_IMPORT.test(code(source));
}

function testFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules") continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.test\.tsx?$/.test(entry.name)) files.push(full);
    }
  };
  walk(path.join(repoRoot, "src"));
  walk(path.join(repoRoot, "scripts"));
  return files;
}
