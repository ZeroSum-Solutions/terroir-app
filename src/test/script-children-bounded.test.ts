// @vitest-environment node
// Every synchronous child in scripts/db/stack.mjs that a vitest worker reaches
// carries a timeout the child guard accepts (src/test/child-guard.ts).
//
// The live suites reach stack.mjs through src/test/live-db-target.ts and
// scripts/local/live-verification.mjs. Without a timeout the guard refuses the
// first docker call, so every guarded live suite failed before its first test.
// CI has no database and no Docker, so this test puts fake `docker` and
// `supabase` executables first and alone on PATH: no real Docker is reached and
// nothing is created. Each fake records its argv and answers like Docker does for
// a missing object. A record proves the child started, which the guard prevents.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  NETWORK,
  candidateStatus,
  ensureNetwork,
  inspectContainer,
  inspectNetwork,
  inspectStackObject,
  projectVolumes,
  requireNetworkId,
} from "../../scripts/db/stack.mjs";
import { MAX_CHILD_TIMEOUT_MS, UnboundedChildProcessError } from "./child-guard";

type Call = { file: string; args: string[]; options: Record<string, unknown> };
type ExecFileSync = (...args: unknown[]) => unknown;

const childModule = createRequire(import.meta.url)("node:child_process") as { execFileSync: ExecFileSync };
const GUARD_REFUSAL = /needs an own enumerable timeout|UnboundedChildProcessError/;
/** These children are short queries: a bound in seconds (at most a minute), not the guard's ceiling. */
const QUERY_CEILING_MS = 60_000;

let dir = "";
let log = "";
let calls: Call[] = [];
let guarded: ExecFileSync | null = null;

function fake(name: string, body: string): void {
  // Builtins only: PATH holds nothing but this directory.
  writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\n${body}\n`, { mode: 0o755 });
}

function started(): string[] {
  try {
    return readFileSync(log, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/** Runs `action`; returns its error, failing when it is the guard's refusal. */
function outcome(action: () => unknown): unknown {
  try {
    action();
    return null;
  } catch (error) {
    expect(error).not.toBeInstanceOf(UnboundedChildProcessError);
    expect(String((error as Error).message)).not.toMatch(GUARD_REFUSAL);
    return error;
  }
}

function expectBounded(call: Call | undefined, ceiling = QUERY_CEILING_MS): void {
  expect(call).toBeDefined();
  const timeout = call?.options.timeout;
  expect(typeof timeout === "number" && Number.isInteger(timeout) && timeout > 0).toBe(true);
  expect(timeout as number).toBeLessThanOrEqual(Math.min(ceiling, MAX_CHILD_TIMEOUT_MS));
  expect(call?.options.killSignal).toBe("SIGKILL");
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "script-children-"));
  log = join(dir, "started.log");
  fake("docker", [
    'case "$1 $2" in',
    '  "volume ls") echo "fake-volume"; exit 0 ;;',
    '  "network create") echo "fake: create refused" >&2; exit 1 ;;',
    "esac",
    'echo "Error: No such object: fake" >&2',
    "exit 1",
  ].join("\n"));
  fake("supabase", 'echo "fake: no stack" >&2\nexit 1');
  vi.stubEnv("PATH", dir);
  // Record what reaches the guard, then call through it unchanged.
  guarded = childModule.execFileSync;
  calls = [];
  const through = guarded;
  childModule.execFileSync = function recorded(this: unknown, ...args: unknown[]): unknown {
    const options = (Array.isArray(args[1]) ? args[2] : args[1]) as Record<string, unknown> | undefined;
    calls.push({ file: String(args[0]), args: Array.isArray(args[1]) ? args[1].map(String) : [], options: { ...options } });
    return through.apply(this, args);
  };
  syncBuiltinESMExports();
});

afterEach(() => {
  if (guarded) childModule.execFileSync = guarded;
  syncBuiltinESMExports();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe("scripts/db/stack.mjs synchronous children under the child guard", () => {
  it("inspectContainer runs docker container inspect with a bound in seconds", () => {
    expect(outcome(() => expect(inspectContainer("fake-container")).toBeNull())).toBeNull();
    expect(started()).toEqual(["docker container inspect fake-container"]);
    expectBounded(calls[0]);
  });

  it("inspectStackObject reads a volume with docker inspect --type volume, bounded", () => {
    expect(outcome(() => expect(inspectStackObject("fake-volume", "volume")).toBeNull())).toBeNull();
    expect(started()).toEqual(["docker inspect --type volume fake-volume"]);
    expectBounded(calls[0]);
  });

  it("inspectNetwork and requireNetworkId run docker network inspect, bounded", () => {
    expect(outcome(() => expect(inspectNetwork()).toBeNull())).toBeNull();
    const error = outcome(() => requireNetworkId());
    expect(String((error as Error).message)).toMatch(/does not exist; run pnpm db:bootstrap first/);
    expect(started()).toEqual([`docker network inspect ${NETWORK}`, `docker network inspect ${NETWORK}`]);
    for (const call of calls) expectBounded(call);
  });

  it("projectVolumes runs docker volume ls, bounded", () => {
    expect(outcome(() => expect(projectVolumes()).toEqual(["fake-volume"]))).toBeNull();
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatch(/^docker volume ls -q --filter label=com\.supabase\.cli\.project=/);
    expectBounded(calls[0]);
  });

  it("ensureNetwork reaches docker network create, bounded, and throws its failure", () => {
    const error = outcome(() => ensureNetwork());
    expect(error).toBeInstanceOf(Error);
    expect(started()[0]).toBe(`docker network inspect ${NETWORK}`);
    expect(started()[1]).toMatch(/^docker network create --driver bridge /);
    expect(calls).toHaveLength(2);
    for (const call of calls) expectBounded(call);
  });

  it("candidateStatus runs supabase status with a bound in seconds", () => {
    const error = outcome(() => candidateStatus());
    expect(String((error as Error).message)).toMatch(/Candidate status unavailable or malformed/);
    expect(started()).toEqual(["supabase status -o json"]);
    expectBounded(calls[0]);
  });
});
