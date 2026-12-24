// @vitest-environment node
// Every synchronous child in a scripts/** module that a vitest worker reaches
// carries a timeout the child guard accepts (src/test/child-guard.ts): the
// stack helpers in scripts/db/stack.mjs, and the exported entry points of the
// other script modules src tests import (select-tests, live-selection,
// agent-viewer, demo-restaurant, collect-database-evidence). The CLI-only children (verify-phase
// and restore-drill run(), the restore-drill readiness probe, container start, restore
// and stop, the types generators and the pinned-image check) are driven through the
// small helpers those scripts export for this test.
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
// The last block pins each CLI script's main() to these helpers: a static scan
// (script-children-scan.ts) refuses any synchronous child outside them.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collectDatabaseEvidence } from "../../scripts/backup/collect-database-evidence.mjs";
import { CHECK_RUN_TIMEOUT_MS, main as selectTestsMain } from "../../scripts/ci/select-tests.mjs";
import * as stack from "../../scripts/db/stack.mjs";
import { VIEWER_STEP_TIMEOUT_MS, runViewer } from "../../scripts/local/agent-viewer.mjs";
import { DEMO_STEP_TIMEOUT_MS, runDemo } from "../../scripts/local/demo-restaurant.mjs";
import { vitestSelection } from "../../scripts/local/live-selection.mjs";
import * as processTree from "../../scripts/local/process-tree.mjs";
import * as verifyPhase from "../../scripts/local/verify-phase.mjs";
import * as restoreDrill from "../../scripts/restore-drill.mjs";
import * as typesDrift from "../../scripts/check-types-drift.mjs";
import * as typesGenerator from "../../scripts/generate-supabase-types.mjs";
import * as dbTypes from "../../scripts/db/types.mjs";
import { MAX_CHILD_TIMEOUT_MS, UnboundedChildProcessError } from "./child-guard";
import { scanScriptChildren, scanScriptFile } from "./script-children-scan";

const {
  NETWORK, candidateStatus, ensureNetwork, inspectContainer, inspectNetwork, inspectStackObject, projectVolumes,
  requireNetworkId,
} = stack;
const verifyPhaseMain = verifyPhase.main;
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
    expect(DEMO_STEP_TIMEOUT_MS).toBeLessThanOrEqual(MAX_CHILD_TIMEOUT_MS);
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

  it("demo-restaurant runDemo runs its default step under the guard", () => {
    const owned = { status: {} } as never;
    const verify = (() => ({ marker: "fake-marker" })) as never;
    const error = outcome(() => runDemo({ action: "retire", owned, verify }));
    expect(String((error as Error).message)).toMatch(/demo:restaurant retire failed \(exit 1\)/);
    expect(started()).toEqual(["pnpm exec tsx scripts/local/demo-restaurant-run.ts retire"]);
  });

  it("verify-phase main refuses a worker environment before its whole-run child can start", () => {
    // main() first refuses any process environment but the wrapper's clean one, so a worker
    // never reaches run(); the CLI-only block below drives run() itself.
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

/** A helper a script exports for this test; undefined (and so a failure) when the script does not export it. */
function exported<T>(module: object, name: string): T {
  const value = (module as Record<string, unknown>)[name];
  expect(typeof value, name).not.toBe("undefined");
  return value as T;
}

type Run = (cmd: string, args: string[], env: NodeJS.ProcessEnv, timeout?: number) => number;
type Spawned = { status: number | null };

describe("CLI-only script children: each one starts under the child guard", () => {
  it("bounds each long CLI child at or below the guard's ceiling", () => {
    const bounds: Array<[object, string]> = [
      [verifyPhase, "RUN_TIMEOUT_MS"], [restoreDrill, "RESTORE_STEP_TIMEOUT_MS"], [restoreDrill, "RESTORE_LONG_STEP_TIMEOUT_MS"],
      [typesDrift, "GENERATOR_TIMEOUT_MS"], [typesGenerator, "LOCAL_GENERATOR_TIMEOUT_MS"],
    ];
    for (const [module, name] of bounds) {
      const bound = exported<number>(module, name);
      expect(Number.isInteger(bound) && bound > 0, name).toBe(true);
      expect(bound, name).toBeLessThanOrEqual(MAX_CHILD_TIMEOUT_MS);
    }
    // The drift check waits for the generator it runs, so its bound is the longer one.
    expect(exported<number>(typesDrift, "GENERATOR_TIMEOUT_MS"))
      .toBeGreaterThan(exported<number>(typesGenerator, "LOCAL_GENERATOR_TIMEOUT_MS"));
  });

  it("verify-phase run() starts the whole verified run under the guard and returns its exit", () => {
    const run = exported<Run>(verifyPhase, "run");
    expect(outcome(() => expect(run("pnpm", ["exec", "vitest", "run"], process.env)).toBe(1))).toBeNull();
    expect(started()).toEqual(["pnpm exec vitest run"]);
  });

  it("verify-phase run() kills a child that outlives its bound and says it timed out", () => {
    fake("pnpm", "exec /bin/sleep 30");
    const run = exported<Run>(verifyPhase, "run");
    const error = outcome(() => run("pnpm", ["exec", "vitest", "run"], process.env, 2_000)); // long enough for a busy machine to start the child
    expect(String((error as Error).message)).toMatch(/^interrupted: pnpm timed out after 2000 ms/);
    expect(started()).toEqual(["pnpm exec vitest run"]);
  });

  it("process-tree reads processes and listeners under the guard, and a failed read is never an empty answer", () => {
    fake("ps", 'echo "fake: no ps" >&2\nexit 1');
    fake("lsof", 'echo "fake: no lsof" >&2\nexit 1');
    expect(String((outcome(() => processTree.processTable()) as Error).message)).toBe("the process list could not be read");
    expect(String((outcome(() => processTree.processCommands([1, 2])) as Error).message)).toBe("the process commands could not be read");
    expect(String((outcome(() => processTree.portListeners(3140)) as Error).message)).toBe("what listens on port 3140 could not be read");
    expect(outcome(() => processTree.workingDirectory(2 ** 30))).toBeNull();
    expect(started().slice(0, 3)).toEqual([
      "ps -axo pid=,ppid=,pgid=,stat=,lstart=", "ps -ww -o pid=,command= -p 1,2", "lsof -nP -iTCP:3140 -sTCP:LISTEN -t",
    ]);
  });

  it("restore-drill run() starts each step under the guard and throws its failure", () => {
    const run = exported<(command: string, args: string[], options?: object) => string>(restoreDrill, "run");
    const error = outcome(() => run("docker", ["cp", "fake.dump", "fake:/tmp/restore.dump"]));
    expect(String((error as Error).message)).toMatch(/^docker cp failed: Error: No such object/);
    expect(started()).toEqual(["docker cp fake.dump fake:/tmp/restore.dump"]);
  });

  it("check-types-drift spawnGenerator() starts the generator under the guard, plain and candidate", () => {
    const script = join(dir, "fake-generator.mjs");
    writeFileSync(script, `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(log)}, "generator " + process.argv.slice(2).join(" ") + "\\n");
process.exit(3);
`);
    const spawnGenerator = exported<(flags: string[], script?: string) => Spawned>(typesDrift, "spawnGenerator");
    for (const flags of [["--local"], ["--local", "--candidate"]]) {
      expect(outcome(() => expect(spawnGenerator(flags, script).status).toBe(3))).toBeNull();
    }
    expect(started()).toEqual(["generator --local", "generator --local --candidate"]);
  });

  it("generate-supabase-types runLocalGenerator() runs supabase gen types under the guard", () => {
    const runLocalGenerator = exported<(args: string[]) => Spawned>(typesGenerator, "runLocalGenerator");
    const args = typesGenerator.localGeneratorArgs(["--local"]) as string[];
    expect(outcome(() => expect(runLocalGenerator(args).status).toBe(1))).toBeNull();
    expect(started()).toEqual(["supabase gen types typescript --local --schema public"]);
  });

  it("generate-supabase-types runLocalGenerator() refuses arguments that are not an array before any child starts", () => {
    const loose = exported<(args: unknown) => Spawned>(typesGenerator, "runLocalGenerator");
    for (const args of [{ timeout: 10 ** 12 }, { cwd: "/" }, "gen", undefined]) {
      expect(() => loose(args), String(args)).toThrow(/^runLocalGenerator\(\) refuses supabase arguments that are not an array$/);
    }
    expect(started()).toEqual([]);
  });

  it("db/types assertPinnedImage() inspects the pinned image under the guard before it refuses", () => {
    // It turns any failure into the refusal, the guard's included: the started log is the evidence.
    const assertPinnedImage = exported<() => void>(dbTypes, "assertPinnedImage");
    expect(() => assertPinnedImage()).toThrow(/the pinned generator image is not cached/);
    expect(started()).toEqual([`docker image inspect ${dbTypes.PGMETA_IMAGE_ID} --format {{.Id}}`]);
  });

  it("db/types runGenerator() runs the pinned generator image under the guard", () => {
    const runGenerator = exported<() => Spawned>(dbTypes, "runGenerator");
    expect(outcome(() => expect(runGenerator().status).toBe(1))).toBeNull();
    expect(started()).toHaveLength(1);
    expect(started()[0]).toMatch(/^docker run --rm --pull never --network \S+ --memory 1g --cpus 1 /);
  });
});

/** Awaits `action`; returns its rejection, failing when it is the guard's refusal. */
async function settled(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
    return null;
  } catch (error) {
    expect(String((error as Error).message)).not.toMatch(GUARD_REFUSAL);
    expect(error).not.toBeInstanceOf(UnboundedChildProcessError);
    return error;
  }
}

type Step = (command: string, args: string[], options?: { timeout?: number }) => string;
type Scratch = { containerName: string; password: string; port: number; dockerImage: string };

describe("restore-drill: the readiness probe, cleanup and long steps", () => {
  it("waitForPostgres() runs pg_isready in the container under the guard", async () => {
    fake("docker", "exit 0");
    const waitForPostgres = exported<(container: string, options?: object) => Promise<void>>(restoreDrill, "waitForPostgres");
    const options = { retries: 1, delayMs: 0, consecutiveRequired: 2 };
    expect(await settled(() => waitForPostgres("fake-scratch", options))).toBeNull();
    expect(started()).toEqual(["docker exec fake-scratch pg_isready -U postgres", "docker exec fake-scratch pg_isready -U postgres"]);
  });

  it("stopScratchContainer() runs docker stop under the guard and ignores its failure", () => {
    const stopScratchContainer = exported<(container: string) => void>(restoreDrill, "stopScratchContainer");
    expect(outcome(() => stopScratchContainer("fake-scratch"))).toBeNull();
    expect(started()).toEqual(["docker stop -t 5 fake-scratch"]);
  });

  it("starts the container and runs pg_restore with the long bound, not the five-minute default", () => {
    const scratch: Scratch = { containerName: "fake-scratch", password: "fake-password", port: 54999, dockerImage: "fake-image" };
    const calls: Array<{ head: string; timeout: number | undefined }> = [];
    const step: Step = (command, args, options) => {
      calls.push({ head: `${command} ${args[0]} ${args.at(-1)}`, timeout: options?.timeout });
      return "";
    };
    exported<(scratch: Scratch, step: Step) => string>(restoreDrill, "startScratchContainer")(scratch, step);
    exported<(scratch: Scratch, step: Step) => string>(restoreDrill, "restoreDump")(scratch, step);
    const long = exported<number>(restoreDrill, "RESTORE_LONG_STEP_TIMEOUT_MS");
    expect(long).toBeGreaterThan(exported<number>(restoreDrill, "RESTORE_STEP_TIMEOUT_MS"));
    expect(calls).toEqual([
      { head: "docker run fake-image", timeout: long },
      { head: "docker exec /tmp/restore.dump", timeout: long },
    ]);
  });

  it("run() refuses a timeout outside 1..900000 ms, or arguments that are not an array, from an importer before any child starts", () => {
    const run = exported<(command: string, args: string[], options?: { timeout?: unknown }) => string>(restoreDrill, "run");
    for (const timeout of [0, -1, 1.5, 900_001, 10 ** 12, Infinity, Number.NaN, "5000"]) {
      expect(() => run("docker", ["cp"], { timeout }), String(timeout)).toThrow(/^run\(\) refuses timeout .*: a step needs a whole number of ms from 1 to 900000$/);
    }
    // Node reads an object in the argument list as the options: run() refuses it, so no unbounded child starts.
    const loose = run as unknown as (command: string, args: unknown) => string;
    for (const args of [{ timeout: 10 ** 12 }, { cwd: "/" }, "cp", undefined]) {
      expect(() => loose("docker", args), String(args)).toThrow(/^run\(\) refuses docker arguments that are not an array$/);
    }
    expect(started()).toEqual([]);
  });

  it("run() says a step timed out and was killed, with and without its stderr", () => {
    const run = exported<Step>(restoreDrill, "run");
    // A longer bound here: the fake must write its stderr before the kill, even on a loaded runner.
    fake("docker", "echo partial-output >&2\nexec /bin/sleep 30");
    const withStderr = outcome(() => run("docker", ["exec", "fake"], { timeout: 2_000 }));
    expect(String((withStderr as Error).message)).toBe("docker exec timed out after 2000 ms and was killed: partial-output");
    fake("docker", "exec /bin/sleep 30");
    const bare = outcome(() => run("docker", ["exec", "fake"], { timeout: 300 }));
    expect(String((bare as Error).message)).toBe("docker exec timed out after 300 ms and was killed");
  });
});

/** The only functions in each CLI script that may start a synchronous child: the helpers above drive each one. */
const BOUNDED_HELPERS: Record<string, string[]> = {
  "scripts/check-types-drift.mjs": ["spawnGenerator"],
  "scripts/db/types.mjs": ["assertPinnedImage", "runGenerator"],
  "scripts/generate-supabase-types.mjs": ["runLocalGenerator"],
  "scripts/local/live-verification.mjs": ["processStartTime"],
  "scripts/local/process-tree.mjs": ["listeningPorts", "portListeners", "processCommands", "processTable", "workingDirectory"],
  "scripts/local/verify-phase.mjs": ["run"],
  "scripts/restore-drill.mjs": ["run", "stopScratchContainer", "waitForPostgres"],
  "scripts/run-vwp-evals.mjs": ["runPlaywrightList", "runVitestFiles"],
};

describe("each CLI script's main() reaches a synchronous child only through its bounded helpers", () => {
  const scan = (text: string, helpers: string[]) => scanScriptChildren(text, helpers, MAX_CHILD_TIMEOUT_MS);

  for (const [script, helpers] of Object.entries(BOUNDED_HELPERS)) {
    it(`${script}: every synchronous child sits in ${helpers.join(", ")} with a timeout and SIGKILL`, () => {
      const { calls, problems } = scanScriptFile(script, helpers, MAX_CHILD_TIMEOUT_MS);
      expect(problems).toEqual([]);
      // Each named helper still holds a child, so the table cannot drift from the script.
      expect([...new Set(calls.map(call => call.helper))].sort()).toEqual(helpers);
    });
  }

  it("browser-run.mjs starts only its one supervised child, and no synchronous one", () => {
    const text = readFileSync("scripts/local/browser-run.mjs", "utf8");
    const { calls, problems } = scanScriptFile("scripts/local/browser-run.mjs", [], MAX_CHILD_TIMEOUT_MS);
    expect(calls).toEqual([]);
    // The one asynchronous import is the only thing the scan has to say about the module.
    expect(problems).toEqual(['imports "spawn": only the synchronous names are parsed']);
    expect(text.match(/\bspawn\(/g)).toHaveLength(1);
  });

  const childImport = (names: string) => `import ${names} from "node:${["child", "process"].join("_")}";\n`;
  const head = `${childImport("{ spawnSync, execFileSync }")}const LONG = 20 * 60 * 1000;\n`;
  const helper = 'function helper() { return spawnSync("x", [], { timeout: 5_000, killSignal: "SIGKILL" }); }\n';
  const problems = (text: string, helpers = ["helper"]) => scan(text, helpers).problems.join("\n");

  it("refuses a raw call in main() or at the top level, however it reaches the synchronous name", () => {
    const cases: Array<[string, RegExp]> = [
      ['function main() { spawnSync("x", []); }\n', /line 4: spawnSync in main is outside the bounded helpers/],
      ['execFileSync("x", [], { timeout: 1, killSignal: "SIGKILL" });\n', /in the top level is outside/],
      ['function main() { const f = () => spawnSync("x", []); f(); }\n', /spawnSync in main is outside/],
      ['function main() { function helper() { spawnSync("x", [], { timeout: 1, killSignal: "SIGKILL" }); } }\n', /in helper is outside/],
      ['function helper2() {}\nconst run = spawnSync;\n', /used other than as a direct call/],
      ['function helper() { return spawnSync("x", []); }\n', /declared more than once/],
    ];
    for (const [body, refusal] of cases) expect(problems(head + helper + body)).toMatch(refusal);
    const aliased = `${childImport("{ execFileSync as exec }")}function main() { exec("x"); }\n`;
    expect(problems(aliased)).toMatch(/line 2: execFileSync in main is outside/);
    const namespace = `${childImport("* as cp")}function main() { cp.execSync("x"); }\nconst f = cp.spawnSync;\n`;
    expect(problems(namespace)).toMatch(/line 2: execSync in main is outside[^]*line 3: cp is used other than to call/);
    const required = `${head}const cp = require("node:${["child", "process"].join("_")}");\n${helper}`;
    expect(problems(required)).toMatch(/line 3: the child module is reached other than by a static import/);
    expect(problems(`${head}function main() { if (0) { }\n`)).toMatch(/the module does not parse/);
  });

  it("reads a regular expression after a keyword as a regular expression (round-1 B1)", () => {
    const sameLine = 'function main(argv) { if (argv.length < 0) return /"/.test("a"), spawnSync("x", []); }\n';
    const nextLines = 'function main(argv) {\n  if (argv.length < 0) return /`/.test("a");\n  if (argv.length < 0) spawnSync("x", []);\n  const z = /`/u; void z;\n}\n';
    expect(problems(head + helper + sameLine)).toMatch(/line 4: spawnSync in main is outside the bounded helpers/);
    expect(problems(head + helper + nextLines)).toMatch(/line 6: spawnSync in main is outside the bounded helpers/);
  });

  it("checks the options object's own properties: a comment, a string, a second key or a later spread is refused", () => {
    const bounds: Array<[string, RegExp]> = [
      ["{ timeout: LONG, killSignal: \"SIGKILL\" }", /timeout \(LONG\) that does not resolve/],
      ["{ timeout: 5_000 }", /no killSignal "SIGKILL"/],
      ["{ timeout: 5_000 /* killSignal: \"SIGKILL\" */ }", /no killSignal "SIGKILL"/],
      ["{ timeout: 5_000, note: 'killSignal: \"SIGKILL\"' }", /no killSignal "SIGKILL"/],
      ["{ timeout: 5_000, killSignal: \"SIGTERM\" }", /no killSignal "SIGKILL"/],
      ["{ killSignal: \"SIGKILL\" }", /has no timeout/],
      ["{ timeout: 5_000, killSignal: \"SIGKILL\", timeout: 0 }", /sets timeout more than once/],
      ["{ timeout: 5_000, killSignal: \"SIGKILL\", ...opts }", /lets a spread or computed key after timeout replace it/],
      ["{ timeout: 5_000, killSignal: \"SIGKILL\", ...(opts ? { env: opts } : { timeout: 0 }) }", /lets a spread or computed key after timeout/],
      ["{ timeout: 5_000, killSignal: \"SIGKILL\", [opts]: 0 }", /lets a spread or computed key after killSignal replace it/],
      ["opts", /passes no options object/],
    ];
    for (const [options, refusal] of bounds) {
      expect(problems(`${head}function helper(opts) { return spawnSync("x", [], ${options}); }\n`)).toMatch(refusal);
    }
    const inert = `${head}function helper(opts) { return spawnSync("x", [], { timeout: 5_000, killSignal: "SIGKILL", ...(opts ? { env: opts } : {}) }); }\n`;
    expect(problems(inert)).toBe("");
    const changed = `${head}function helper() { const o = { timeout: 5_000, killSignal: "SIGKILL" }; o.timeout = 0; return spawnSync("x", [], o); }\n`;
    expect(problems(changed)).toMatch(/uses its options object \(o\) on line 3 other than to read a property/);
  });

  it("checks every call of a helper whose caller sets the timeout (round-1 W1)", () => {
    const positional = `${head}function run(cmd, env, timeout = 60_000) { return spawnSync(cmd, [], { env, timeout, killSignal: "SIGKILL" }); }\n`;
    expect(problems(`${positional}function main() { run("x", {}); run("x", {}, 30_000); }\n`, ["run"])).toBe("");
    expect(problems(`${positional}function main() { run("x", {}, 10 ** 12); }\n`, ["run"]))
      .toMatch(/line 4: run\(\) passes a timeout \(10 \*\* 12\) that does not resolve/);
    expect(problems(`${positional}function main() { run("x", {}, LONG); }\n`, ["run"])).toMatch(/run\(\) passes a timeout \(LONG\)/);
    expect(problems(`${positional}const runner = run;\n`, ["run"])).toMatch(/line 4: run is used other than as a call or a parameter default/);
    const options = `${head}function run(cmd, options = {}) {\n  const o = { ...options, timeout: options.timeout ?? 60_000, killSignal: "SIGKILL" };\n  return spawnSync(cmd, [], o);\n}\n`;
    const fine = 'function start(step = run) { return step("x", { timeout: 30_000 }); }\nfunction main() { run("x"); run("x", { stdio: "ignore" }); }\n';
    expect(problems(options + fine, ["run"])).toBe("");
    const callers: Array<[string, RegExp]> = [
      ['function main() { run("x", { timeout: LONG }); }\n', /run\(\) passes a timeout \(LONG\)/],
      ['function start(step = run) { return step("x", { timeout: 0 }); }\n', /step\(\) passes a timeout \(0\)/],
      ['function main(extra) { run("x", { ...extra }); }\n', /passes options with a spread, a computed key/],
      ['function main(extra) { run("x", extra); }\n', /passes options the scan cannot read/],
    ];
    for (const [body, refusal] of callers) expect(problems(options + body, ["run"])).toMatch(refusal);
    const before = `${head}function run(cmd, options = {}) { return spawnSync(cmd, [], { timeout: options.timeout ?? 60_000, killSignal: "SIGKILL", ...options }); }\n`;
    expect(problems(before, ["run"])).toMatch(/lets a spread or computed key after timeout replace it/);
  });

  it("does not count a name in a comment, a string, a template or a regular expression", () => {
    const text = `${childImport("{ spawnSync }")}// spawnSync("x")\nconst a = "spawnSync(";\nconst b = \`spawnSync(\${a}\`;\nconst c = /spawnSync\\(/u;\nconst d = /[//]x/u;\n`;
    expect(scan(text, ["helper"])).toEqual({ calls: [], problems: [] });
  });

  // Round 3: names are resolved with the checker, so a shadowing local or parameter is not the module's binding.
  const positional = `${head}const SHORT = 5_000;\nfunction run(cmd, env, timeout = 60_000) { return spawnSync(cmd, [], { env, timeout, killSignal: "SIGKILL" }); }\n`;
  const optionsRun = `${head}const SHORT = 5_000;\nfunction run(cmd, options = {}) {\n  const o = { ...options, timeout: options.timeout ?? 60_000, killSignal: "SIGKILL" };\n  return spawnSync(cmd, [], o);\n}\n`;

  it("accepts only an omitted timeout, folded literals or a module top-level const at a caller-set call site (round-2 B1, W3)", () => {
    const fine = 'function main() { run("x", {}); run("x", {}, SHORT); run("x", {}, 2 * 15_000); }\n';
    expect(problems(positional + fine, ["run"])).toBe("");
    const refused: Array<[string, string, RegExp]> = [
      [positional, 'function main() { const SHORT = 10 ** 12; run("x", {}, SHORT); }\n', /run\(\) passes a timeout \(SHORT\) that does not resolve/],
      [positional, 'function main(STEP) { run("x", {}, STEP); }\n', /run\(\) passes a timeout \(STEP\)/],
      [optionsRun, 'function main(STEP) { run("x", { timeout: STEP }); }\n', /run\(\) passes a timeout \(STEP\)/],
      [positional, 'function main() { const undefined = 10 ** 12; run("x", {}, undefined); }\n', /run\(\) passes a timeout \(undefined\)/],
      [positional, 'function main() { run("x", {}, undefined); }\n', /run\(\) passes a timeout \(undefined\)/],
      [positional, 'let LET = 5_000;\nfunction main() { run("x", {}, LET); }\n', /run\(\) passes a timeout \(LET\)/],
      [positional, 'function main() { run("x", {}, SHORT + Number.MAX_SAFE_INTEGER); }\n', /passes a timeout \(SHORT \+ /],
      [optionsRun, 'function main() { run("x", { timeout }); }\n', /passes a timeout the scan cannot read/],
      [optionsRun, 'function main() { run("x", { __proto__: { timeout: 10 ** 12 } }); }\n', /a __proto__ key/],
      [optionsRun, 'function main() { run("x", { get timeout() { return 10 ** 12; } }); }\n', /an accessor/],
    ];
    for (const [base, body, refusal] of refused) expect(problems(base + body, ["run"])).toMatch(refusal);
    const shadowInHelper = `${head}const STEP = 5_000;\nfunction helper() { const STEP = 10 ** 12; return spawnSync("x", [], { timeout: STEP, killSignal: "SIGKILL" }); }\n`;
    expect(problems(shadowInHelper)).toMatch(/has a timeout \(STEP\) that does not resolve/);
    const sameName = 'function runSql({ run }) { return run("x", {}, 10 ** 12); }\nfunction main() { return runSql({ run: () => 0 }); }\n';
    expect(problems(positional + sameName, ["run"])).toBe(""); // a parameter that shares the helper's name is not the helper
  });

  it("refuses eval, the function constructor, vm and with anywhere in the module (round-2 B2)", () => {
    const bodies: Array<[string, RegExp]> = [
      ['function main() { eval("spawnSync(\\"x\\", [])"); }\n', /line 4: eval runs text as code/],
      ['function main() { (0, eval)("1"); }\n', /eval runs text as code/],
      ['function main() { globalThis.eval("1"); }\n', /eval runs text as code/],
      ['function main() { globalThis["eval"]("1"); }\n', /\["eval"\] runs text as code/],
      ['function main() { new Function("return 1")(); }\n', /Function runs text as code/],
      ['function main() { (() => 0).constructor("return 1")(); }\n', /constructor runs text as code/],
      ['import vm from "node:vm";\n', /an import of node:vm/],
      ['function main() { return import("vm"); }\n', /an import of vm/],
      ['function main(o) { with (o) { spawnSync("x", []); } }\n', /line 4: a with statement/],
    ];
    for (const [body, refusal] of bodies) expect(problems(head + helper + body)).toMatch(refusal);
  });

  it("refuses a write to a caller-set timeout or options parameter inside the helper (round-2 W1)", () => {
    const writes = ["timeout = 10 ** 12;", "timeout++;", "[timeout] = [10 ** 12];", "({ t: timeout } = { t: 0 });"];
    for (const write of writes) {
      const source = `${head}function run(cmd, timeout = 60_000) { ${write} return spawnSync(cmd, [], { timeout, killSignal: "SIGKILL" }); }\n`;
      expect(problems(source, ["run"]), write).toMatch(/run writes its timeout parameter \(timeout\)/);
    }
    const changes = ["options.timeout = 10 ** 12;", "delete options.timeout;", "Object.assign(options, { timeout: 0 });", "options.reset();"];
    for (const change of changes) {
      const source = `${head}function run(cmd, options = {}) { ${change} return spawnSync(cmd, [], { ...options, timeout: options.timeout ?? 60_000, killSignal: "SIGKILL" }); }\n`;
      expect(problems(source, ["run"]), change).toMatch(/run uses its options parameter \(options\) other than to read a property or spread it/);
    }
  });

  it("reads the options where the child API does and refuses an argument after them (round-2 W2)", () => {
    const bounds = '{ timeout: 5_000, killSignal: "SIGKILL" }';
    expect(problems(`${head}function helper() { return spawnSync("x", [], {}, ${bounds}); }\n`)).toMatch(/passes an argument after its options/);
    expect(problems(`${head}function helper() { return spawnSync("x", ${bounds}); }\n`)).toMatch(/passes no options object/);
    const exec = `${childImport("{ execSync }")}function helper() { return execSync("x", ${bounds}); }\n`;
    expect(problems(exec)).toBe("");
    expect(problems(`${childImport("{ execSync }")}function helper() { return execSync("x", {}, ${bounds}); }\n`)).toMatch(/passes an argument after its options/);
  });

  it("refuses an export of a child binding or a helper, and any re-export or self-import (round-2 W4)", () => {
    const cases: Array<[string, RegExp]> = [
      ["export { spawnSync as raw };\n", /exports a child binding \(spawnSync\)/],
      ["export { helper as step };\n", /exports the helper helper under another binding/],
      ["export default spawnSync;\n", /spawnSync is used other than as a direct call/],
      ['export { helper } from "./script.mjs";\n', /a re-export from another module/],
      ['export * from "./other.mjs";\n', /a re-export from another module/],
      ['import * as self from "./script.mjs";\nfunction main() { self.helper(); }\n', /the module imports itself/],
    ];
    for (const [body, refusal] of cases) expect(problems(head + helper + body)).toMatch(refusal);
    expect(problems(`${optionsRun}export { run as step };\n`, ["run"])).toMatch(/exports the helper run under another binding/);
  });

  it("refuses every other way to reach a child binding (the round-2 no-finding list)", () => {
    const bodies: Array<[string, RegExp]> = [
      ['function main() { Reflect.apply(spawnSync, null, ["x", []]); }\n', /spawnSync is used other than as a direct call/],
      ['function main() { spawnSync.call(null, "x", []); }\n', /spawnSync is used other than as a direct call/],
      ['function main() { ["x"].map(spawnSync); }\n', /spawnSync is used other than as a direct call/],
      ['function main(f = spawnSync) { f("x"); }\n', /spawnSync is used other than as a direct call/],
      ['const run = function () { return spawnSync("x", [], { timeout: 1, killSignal: "SIGKILL" }); };\n', /in the top level is outside/],
      ['class C { m() { return spawnSync("x", [], { timeout: 1, killSignal: "SIGKILL" }); } }\n', /in the top level is outside/],
    ];
    for (const [body, refusal] of bodies) expect(problems(head + helper + body)).toMatch(refusal);
    const namespace = `${childImport("* as cp")}function main() { const { spawnSync: s } = cp; s("x"); }\n`;
    expect(problems(namespace)).toMatch(/cp is used other than to call a synchronous name directly/);
    const bare = `import { spawnSync } from "${["child", "process"].join("_")}";\nfunction main() { spawnSync("x"); }\n`;
    expect(problems(bare)).toMatch(/spawnSync in main is outside/);
  });

  it("allows a conditional spread after the bounds only when it cannot set either (check-types-drift)", () => {
    const spreads: Array<[string, RegExp | ""]> = [
      ["...(opts ? { env: opts } : {})", ""],
      ['...(opts ? { "timeout": 0 } : {})', /lets a spread or computed key after/],
      ["...(opts ? { timeout } : {})", /lets a spread or computed key after/],
      ["...(opts ? { ...opts } : {})", /lets a spread or computed key after/],
      ["...(opts ? { [opts]: 0 } : {})", /lets a spread or computed key after/],
      ["...(opts ? { get timeout() { return 0; } } : {})", /lets a spread or computed key after/],
      ["...(opts ? opts : {})", /lets a spread or computed key after/],
    ];
    for (const [spread, refusal] of spreads) {
      const source = `${head}const timeout = 1;\nfunction helper(opts) { return spawnSync("x", [], { timeout: 5_000, killSignal: "SIGKILL", ${spread} }); }\n`;
      if (refusal === "") expect(problems(source), spread).toBe("");
      else expect(problems(source), spread).toMatch(refusal);
    }
  });

  it("refuses an object where a child's argument list goes, at the child and at a helper that forwards its list", () => {
    const bounds = '{ timeout: 5_000, killSignal: "SIGKILL" }';
    const direct: Array<[string, RegExp | ""]> = [
      [`spawnSync("x", [], ${bounds})`, ""],
      [`spawnSync("x", {}, ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", ({ cwd: "/" }), ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", flag ? [] : {}, ${bounds})`, /passes an argument list the scan cannot read/],
      [`execFileSync("x", LIST, ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", flag || {}, ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", flag && {}, ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", LIST ?? [], ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", (0, {}), ${bounds})`, /passes an argument list the scan cannot read/],
      [`spawnSync("x", flag ?? [], ${bounds})`, /builds its argument list from its parameter flag other than as the bare name/],
      [`spawnSync("x", ["a", flag], ${bounds})`, ""],
    ];
    for (const [child, refusal] of direct) {
      const source = `${head}const LIST = { cwd: "/" };
function helper(flag) { return ${child}; }
`;
      if (refusal === "") expect(problems(source), child).toBe("");
      else expect(problems(source), child).toMatch(refusal);
    }
    const forward = `${head}function run(cmd, args, env) { return spawnSync(cmd, args, { env, timeout: 5_000, killSignal: "SIGKILL" }); }\n`;
    const calls: Array<[string, RegExp | ""]> = [
      ['function main() { run("x", ["a"], {}); }\n', ""],
      ['function main() { run("x", {}, process.env); }\n', /line 4: run\(\) passes an argument list the scan cannot read/],
      ['const OPTS = { cwd: "/" };\nfunction main() { run("x", OPTS); }\n', /run\(\) passes an argument list the scan cannot read/],
      ['function main(step = run) { step("x", {}); }\n', /step\(\) passes an argument list the scan cannot read/],
      ['export const step = run;\n', /run is used other than as a call or a parameter default/],
    ];
    for (const [body, refusal] of calls) {
      if (refusal === "") expect(problems(forward + body, ["run"]), body).toBe("");
      else expect(problems(forward + body, ["run"]), body).toMatch(refusal);
    }
    const defaulted = `${head}function run(cmd, args = {}) { return spawnSync(cmd, args, ${bounds}); }\n`;
    expect(problems(defaulted, ["run"])).toMatch(/passes an argument list the scan cannot read/);
    const two = `${head}function run(a, b) { spawnSync("x", a, ${bounds}); return execFileSync("y", b, ${bounds}); }\n`;
    expect(problems(`${two}function main() { run(["a"], ["b"]); }\n`, ["run"])).toBe("");
    expect(problems(`${two}function main() { run({}, ["b"]); }\n`, ["run"])).toMatch(/run\(\) passes an argument list the scan cannot read/);
    expect(problems(`${two}function main() { run(["a"], {}); }\n`, ["run"])).toMatch(/run\(\) passes an argument list the scan cannot read/);
    const written = `${head}function run(cmd, args) { args = {}; return spawnSync(cmd, args, ${bounds}); }\n`;
    expect(problems(written, ["run"])).toMatch(/run writes its arguments parameter \(args\)/);
  });

  it("accepts only an array literal, the helper's own list parameter or a declared call as an argument list (round-3 B1)", () => {
    const B = '{ timeout: 5_000, killSignal: "SIGKILL" }';
    const base = `${head}const SHORT = 5_000;\n`;
    const forward = `${base}function run(cmd, args, env) { return spawnSync(cmd, args, { env, timeout: SHORT, killSignal: "SIGKILL" }); }\n`;
    const refused = /passes an argument list the scan cannot read/;
    // The round-3 review's fixtures, and the other forms the allow-list leaves out.
    const cases: Array<[string, RegExp]> = [
      [`${base}function run(cmd, list) { const a = list; return spawnSync(cmd, a, ${B}); }\nfunction main() { run("sh", { input: "sleep 999" }); }\n`, refused],
      [`${base}function run(cmd) { return spawnSync(cmd, arguments[1], ${B}); }\nfunction main() { run("sh", { input: "x" }); }\n`, refused],
      [`${base}function run() { return (list) => spawnSync("sh", list, ${B}); }\nfunction main() { run()({ input: "x" }); }\n`, refused],
      [`${forward}function main(argv) { if (argv.length < 0) run("sh", process.env); }\n`, /line 5: run\(\) passes an argument list/],
      [`${forward}const OPTS = Object.freeze({ input: "x" });\nfunction main() { run("sh", OPTS); }\n`, /line 6: run\(\) passes an argument list/],
      [`${forward}let OPTS = [];\nOPTS = { input: "x" };\nfunction main() { run("sh", OPTS); }\n`, /line 7: run\(\) passes an argument list/],
      [`${base}function run() { return spawnSync("sh", new Object(), ${B}); }\n`, refused],
      [`${forward}function main() { run("sh", JSON.parse("{}")); }\n`, /line 5: run\(\) passes an argument list/],
      [`${base}function run(cmd, args) { var args = { input: "x" }; return spawnSync(cmd, args, ${B}); }\n`, refused],
      [`${base}function run(cmd, ...args) { return spawnSync(cmd, args, ${B}); }\n`, refused],
      [`${base}function run() { return spawnSync("sh", new Array(3), ${B}); }\n`, refused],
      [`${base}function run(flag) { return spawnSync("sh", flag ? ["a"] : ["b"], ${B}); }\n`, refused],
      [`${base}function run() { return spawnSync("sh", \`a\`, ${B}); }\n`, refused],
      [`${base}function run() { return spawnSync("sh", (["a"]), ${B}); }\n`, refused],
      [`${base}function list() { return ["a"]; }\nlist = () => ({});\nfunction run() { return spawnSync("sh", list(), ${B}); }\n`, refused],
      [`${base}const list = () => ({});\nfunction run() { return spawnSync("sh", list(), ${B}); }\n`, refused],
      [`${forward}function main() { [["a"]].forEach((l) => run("sh", l)); }\n`, refused],
      [`${forward}function main() { const a = ["a"]; run("sh", a); }\n`, refused],
      [`${forward}function main(list) { return run("sh", list); }\n`, refused],
    ];
    for (const [source, refusal] of cases) expect(problems(source, ["run"]), source).toMatch(refusal);
    // Accepted: an omitted list, an array literal (any elements), a declared call, and a helper's own tracked list parameter.
    const fine = `${forward}function list() { return ["a"]; }\nfunction main(x) { run("sh"); run("sh", [x, ...x]); run("sh", list(x)); }\n`;
    expect(problems(fine, ["run"])).toBe("");
    const nested = `${forward}function outer(list) { spawnSync("y", list, ${B}); return run("sh", list); }\nfunction main() { outer(["a"]); }\n`;
    expect(problems(nested, ["run", "outer"])).toBe("");
    expect(problems(`${nested}function other() { return outer({}); }\n`, ["run", "outer"])).toMatch(/line 7: outer\(\) passes an argument list/);
  });

  it("refuses a declared call whose name is declared again: the later binding is what runs (round-4 W2)", () => {
    const forward = `${head}const SHORT = 5_000;\nfunction run(cmd, args, env) { return spawnSync(cmd, args, { env, timeout: SHORT, killSignal: "SIGKILL" }); }\n`;
    const redeclared = [
      'function list() { return ["a"]; } var list = () => ({ input: "x" }); function main() { run("sh", list()); }\n',
      'function list() { return ["a"]; } function list() { return { input: "x" }; } function main() { run("sh", list()); }\n',
    ];
    for (const body of redeclared) expect(problems(forward + body, ["run"]), body).toMatch(/line 5: run\(\) passes an argument list the scan cannot read/);
  });

  it("refuses a data: import and a local import the program cannot resolve, and a timeout taken from one", () => {
    const imports: Array<[string, RegExp]> = [
      ['import "data:text/javascript,1";\n', /line 4: an import of a data: module/],
      ['function main() { return import("data:text/javascript,1"); }\n', /an import of a data: module/],
      ['import * as self from "./script.mjs?x";\n', /an import the scan cannot resolve \(\.\/script\.mjs\?x\)/],
      ['import { T } from "./no-such-module.mjs";\n', /an import the scan cannot resolve/],
      ['import { T } from "#no-such-alias";\n', /an import the scan cannot resolve/],
      ['import { T } from "file:///no-such-module.mjs";\n', /an import the scan cannot resolve/],
    ];
    for (const [body, refusal] of imports) expect(problems(head + helper + body), body).toMatch(refusal);
    const unresolvedTimeout = `${head}import { T } from "./no-such-module.mjs";\nfunction helper() { return spawnSync("x", [], { timeout: T, killSignal: "SIGKILL" }); }\n`;
    expect(problems(unresolvedTimeout)).toMatch(/has a timeout \(T\) that does not resolve/);
  });
});
