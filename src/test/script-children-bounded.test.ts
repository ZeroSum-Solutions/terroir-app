// @vitest-environment node
// Every synchronous child in a scripts/** module that a vitest worker reaches
// carries a timeout the child guard accepts (src/test/child-guard.ts): the
// stack helpers in scripts/db/stack.mjs, and the exported entry points of the
// other script modules src tests import (select-tests, live-selection,
// agent-viewer, collect-database-evidence).
//
// The live suites reach stack.mjs through src/test/live-db-target.ts and
// scripts/local/live-verification.mjs. Without a timeout the guard refuses the
// first docker call, so every guarded live suite failed before its first test.
// CI has no database and no Docker, so this test puts fake `docker`, `supabase`,
// `git`, `pnpm` and `psql` executables first and alone on PATH: no real Docker is reached and
// nothing is created. Each fake records its argv and answers like Docker does for
// a missing object. A record proves the child started: the guard refuses a call
// before it starts unless it carries a positive timeout of at most
// MAX_CHILD_TIMEOUT_MS and kills with SIGKILL, so a started child was bounded.
// This file imports no child API itself (contracts/bounded-child.test.ts).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collectDatabaseEvidence } from "../../scripts/backup/collect-database-evidence.mjs";
import { CHECK_RUN_TIMEOUT_MS, main as selectTestsMain } from "../../scripts/ci/select-tests.mjs";
import * as stack from "../../scripts/db/stack.mjs";
import { VIEWER_STEP_TIMEOUT_MS, runViewer } from "../../scripts/local/agent-viewer.mjs";
import { vitestSelection } from "../../scripts/local/live-selection.mjs";
import { main as verifyPhaseMain } from "../../scripts/local/verify-phase.mjs";
import { MAX_CHILD_TIMEOUT_MS, UnboundedChildProcessError } from "./child-guard";

const {
  NETWORK, candidateStatus, ensureNetwork, inspectContainer, inspectNetwork, inspectStackObject, projectVolumes,
  requireNetworkId,
} = stack;
const GUARD_REFUSAL = /needs an own enumerable timeout|UnboundedChildProcessError/;
/** These children are short queries: a bound in seconds (at most a minute), not the guard's ceiling. */
const QUERY_CEILING_MS = 60_000;

let dir = "";
let log = "";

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
    // The message first: a red run then prints the whole refusal and the call it names.
    expect(String((error as Error).message)).not.toMatch(GUARD_REFUSAL);
    expect(error).not.toBeInstanceOf(UnboundedChildProcessError);
    return error;
  }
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
  fake("git", 'echo "fake: not a repository" >&2\nexit 128');
  fake("pnpm", 'echo "fake: no pnpm" >&2\nexit 1');
  fake("psql", 'echo "fake: no server" >&2\nexit 2');
  vi.stubEnv("PATH", dir);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe("scripts/db/stack.mjs synchronous children under the child guard", () => {
  it("bounds its Docker and Supabase status queries in seconds, not the guard's ceiling", () => {
    const bounds = stack as unknown as Record<string, unknown>;
    for (const name of ["DOCKER_QUERY_TIMEOUT_MS", "SUPABASE_STATUS_TIMEOUT_MS"]) {
      const bound = bounds[name];
      expect(Number.isInteger(bound) && (bound as number) > 0, name).toBe(true);
      expect(bound as number, name).toBeLessThanOrEqual(Math.min(QUERY_CEILING_MS, MAX_CHILD_TIMEOUT_MS));
    }
  });

  it("inspectContainer runs docker container inspect under the guard", () => {
    expect(outcome(() => expect(inspectContainer("fake-container")).toBeNull())).toBeNull();
    expect(started()).toEqual(["docker container inspect fake-container"]);
  });

  it("inspectStackObject reads a volume with docker inspect --type volume", () => {
    expect(outcome(() => expect(inspectStackObject("fake-volume", "volume")).toBeNull())).toBeNull();
    expect(started()).toEqual(["docker inspect --type volume fake-volume"]);
  });

  it("inspectNetwork and requireNetworkId run docker network inspect", () => {
    expect(outcome(() => expect(inspectNetwork()).toBeNull())).toBeNull();
    const error = outcome(() => requireNetworkId());
    expect(String((error as Error).message)).toMatch(/does not exist; run pnpm db:bootstrap first/);
    expect(started()).toEqual([`docker network inspect ${NETWORK}`, `docker network inspect ${NETWORK}`]);
  });

  it("projectVolumes runs docker volume ls", () => {
    expect(outcome(() => expect(projectVolumes()).toEqual(["fake-volume"]))).toBeNull();
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatch(/^docker volume ls -q --filter label=com\.supabase\.cli\.project=/);
  });

  it("ensureNetwork reaches docker network create and throws its failure", () => {
    const error = outcome(() => ensureNetwork());
    expect(error).toBeInstanceOf(Error);
    expect(started()[0]).toBe(`docker network inspect ${NETWORK}`);
    expect(started()[1]).toMatch(/^docker network create --driver bridge /);
  });

  it("candidateStatus runs supabase status under the guard", () => {
    const error = outcome(() => candidateStatus());
    expect(String((error as Error).message)).toMatch(/Candidate status unavailable or malformed/);
    expect(started()).toEqual(["supabase status -o json"]);
  });
});

/** Silences a script's own console lines; the started log is the evidence. */
function quiet(): void {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
}

describe("other script modules src tests import: their synchronous children under the child guard", () => {
  it("bounds each long check run at or below the guard's ceiling", () => {
    expect(CHECK_RUN_TIMEOUT_MS).toBeLessThanOrEqual(MAX_CHILD_TIMEOUT_MS);
    expect(VIEWER_STEP_TIMEOUT_MS).toBeLessThanOrEqual(MAX_CHILD_TIMEOUT_MS);
  });

  it("select-tests plan reads the diff with git under the guard (gitRun)", () => {
    quiet();
    expect(outcome(() => expect(selectTestsMain(["plan", "--event=pull_request"])).toBe(0))).toBeNull();
    expect(started()[0]).toMatch(/^git -c core\.quotepath=false rev-parse HEAD$/);
  });

  it("select-tests run lint spawns the selected eslint under the guard and returns its exit", () => {
    quiet();
    expect(outcome(() => expect(selectTestsMain(["run", "lint", "--event=workflow_dispatch"])).toBe(1))).toBeNull();
    expect(started()).toEqual(["pnpm exec eslint"]);
  });

  it("live-selection vitestSelection lists through pnpm under the guard and refuses its failure", () => {
    const error = outcome(() => vitestSelection(["src/fake-live.test.ts"]));
    expect(String((error as Error).message)).toMatch(/REFUSING: vitest could not list the files/);
    expect(started()[0]).toMatch(/^pnpm exec vitest list --filesOnly --json=\S+ src\/fake-live\.test\.ts$/);
  });

  it("agent-viewer runViewer runs its default fixture step under the guard", () => {
    const owned = { status: {} } as never;
    const verify = (() => ({ marker: "fake-marker" })) as never;
    const error = outcome(() => runViewer({ action: "provision", out: undefined, owned, verify }));
    expect(String((error as Error).message)).toMatch(/agent:viewer provision failed \(exit 1\)/);
    expect(started()).toEqual(["pnpm exec tsx scripts/local/agent-viewer-fixture.ts provision"]);
  });

  it("verify-phase main refuses a worker environment before its unbounded whole-run child can start", () => {
    // run() in verify-phase.mjs spawns the whole verified run with no timeout (a bound at or
    // below the guard's ceiling could kill a long live run). It is reachable only through main(),
    // whose first check refuses any process environment but the wrapper's clean one: a worker never gets there.
    expect(() => verifyPhaseMain(["src/fake-live.test.ts"])).toThrow(/clean process environment/);
    expect(started()).toEqual([]);
  });

  it("collect-database-evidence runs psql under the guard and throws its failure", async () => {
    let error: unknown = null;
    try {
      await collectDatabaseEvidence();
    } catch (caught) {
      error = caught;
    }
    expect(String((error as Error).message)).not.toMatch(GUARD_REFUSAL);
    expect(error).not.toBeInstanceOf(UnboundedChildProcessError);
    expect(String((error as Error).message)).toMatch(/Database evidence query failed/);
    // The query text spans lines, so count the children by their recorded prefix: one psql, nothing else.
    const text = started().join("\n");
    expect(text).toMatch(/^psql service=\S+ -X -A -t -q -v ON_ERROR_STOP=1 -c /);
    expect(text.match(/^(docker|supabase|git|pnpm|psql) /gm)).toEqual(["psql "]);
  });
});
