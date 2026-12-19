// @vitest-environment node
//
// The runtime guard (src/test/child-guard.ts) is the boundary for synchronous
// child processes in vitest: vitest.setup.ts installs it in every worker, and a
// spawnSync, execSync or execFileSync call without a positive whole-number
// timeout throws UnboundedChildProcessError before any child starts. A text scan
// cannot see an escaped or computed module name; the guard sees every route,
// because every route ends at the same module object.
//
// The probe runs in its own bounded node process, so that this file can install
// and call the guard from a clean start. Each case uses a command that would
// create a marker file, so "no child started" is a file that is absent.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { runBounded } from "../bounded-child";

// Built in parts so that this file never contains the module name as one word.
const childModule = ["child", "process"].join("_");
const INSTALLER = resolve(process.cwd(), "src/test/child-guard.ts");
const SYNC_NAMES = ["spawnSync", "execSync", "execFileSync"] as const;
const ROUTES = ["named", "namespace", "dynamic", "createRequire", "concatRequire", "escaped", "template"] as const;
const BAD_TIMEOUTS = ["0", "-1", "NaN", "Infinity", "1.5", '"10000"'] as const;

/** The one API the in-worker check calls. */
type ChildApi = { execSync: (command: string) => unknown };
type Outcome = { label: string; error: { name: string; message: string } | null; started: boolean };
type ProbeReport = { outcomes: Outcome[]; firstInstall: unknown; secondInstall: unknown; sameAfterSecond: boolean };

const PROBE = `
import { spawnSync as namedSpawn, execSync as namedExec, execFileSync as namedExecFile } from "node:${childModule}";
import * as namespace from "node:${childModule}";
import { spawnSync as escSpawn, execSync as escExec, execFileSync as escExecFile } from "node:child\\u005fprocess";
import { execSync as reExec } from "./reexport.mjs";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";

const [installerUrl, dir, mark] = process.argv.slice(2);
const { installChildGuard } = await import(installerUrl);
const firstInstall = installChildGuard();
const req = createRequire(import.meta.url);
const viaRequire = req("node:${childModule}");
const viaConcat = req("child_" + "process");
const dynamic = await import("node:${childModule}");
const part = "process";
const template = await import(\`node:child_\${part}\`);
const routes = {
  named: { spawnSync: namedSpawn, execSync: namedExec, execFileSync: namedExecFile },
  namespace, dynamic, createRequire: viaRequire, concatRequire: viaConcat,
  escaped: { spawnSync: escSpawn, execSync: escExec, execFileSync: escExecFile },
  template,
};
const node = process.execPath;
const shell = m => \`"\${node}" "\${mark}" "\${m}"\`;
const writer = m => "require('fs').writeFileSync(" + JSON.stringify(m) + ", 'x')";
const outcomes = [];
let n = 0;
function attempt(label, call) {
  const marker = join(dir, "marker-" + n++);
  let error = null;
  try { call(marker); } catch (caught) { error = { name: String(caught?.name), message: String(caught?.message) }; }
  outcomes.push({ label, error, started: existsSync(marker) });
}
const unbounded = {
  spawnSync: (f, m) => f(node, [mark, m]),
  execSync: (f, m) => f(shell(m)),
  execFileSync: (f, m) => f(node, [mark, m]),
};
for (const [route, mod] of Object.entries(routes)) {
  for (const [name, call] of Object.entries(unbounded)) attempt(\`unbounded \${route}.\${name}\`, m => call(mod[name], m));
}
attempt("unbounded reexport.execSync", m => reExec(shell(m)));
const cp = viaRequire;
attempt("overload spawnSync(file, args, {})", m => cp.spawnSync(node, [mark, m], {}));
attempt("overload spawnSync(file, undefined, options)", m => cp.spawnSync(node, undefined, { input: writer(m) }));
attempt("overload spawnSync(file, options)", m => cp.spawnSync(node, { input: writer(m), killSignal: "SIGKILL" }));
attempt("overload spawnSync(file)", m => { cp.spawnSync(node + "-c9r-absent"); });
attempt("overload execSync(command, {timeout: undefined})", m => cp.execSync(shell(m), { timeout: undefined }));
attempt("overload execFileSync(file, options)", m => cp.execFileSync(node, { input: writer(m) }));
attempt("overload execFileSync(file, undefined, options)", m => cp.execFileSync(node, undefined, { input: writer(m) }));
attempt("overload execFileSync(file)", m => cp.execFileSync(node + "-c9r-absent"));
for (const bad of [${BAD_TIMEOUTS.map(value => `[${JSON.stringify(value)}, ${value}]`).join(", ")}]) {
  attempt(\`bad timeout \${bad[0]} spawnSync\`, m => cp.spawnSync(node, [mark, m], { timeout: bad[1] }));
  attempt(\`bad timeout \${bad[0]} execSync\`, m => cp.execSync(shell(m), { timeout: bad[1] }));
  attempt(\`bad timeout \${bad[0]} execFileSync\`, m => cp.execFileSync(node, [mark, m], { timeout: bad[1] }));
}
const before = cp.execSync;
const secondInstall = installChildGuard();
const sameAfterSecond = cp.execSync === before;
const bound = { timeout: 30000, killSignal: "SIGKILL" };
attempt("bounded spawnSync(file, args, options)", m => {
  const result = cp.spawnSync(node, [mark, m], bound);
  if (result.status !== 0) throw new Error("status " + result.status);
});
attempt("bounded spawnSync(file, options)", m => cp.spawnSync(node, { ...bound, input: writer(m) }));
attempt("bounded execSync(command, options)", m => cp.execSync(shell(m), bound));
attempt("bounded execFileSync(file, args, options)", m => cp.execFileSync(node, [mark, m], bound));
attempt("bounded execFileSync(file, undefined, options)", m => cp.execFileSync(node, undefined, { ...bound, input: writer(m) }));
attempt("bounded namedExec after a second install", m => namedExec(shell(m), bound));
process.stdout.write(JSON.stringify({ outcomes, firstInstall, secondInstall, sameAfterSecond }));
`;

const dir = mkdtempSync(join(tmpdir(), "child-guard-probe-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

let report: ProbeReport | undefined;
/** Runs the probe once, in a bounded node process, and returns its report. */
function probe(): ProbeReport {
  if (report) return report;
  writeFileSync(join(dir, "mark.cjs"), 'require("fs").writeFileSync(process.argv[2], "x");\n');
  writeFileSync(join(dir, "reexport.mjs"), `export { execSync } from "node:${childModule}";\n`);
  writeFileSync(join(dir, "probe.mjs"), PROBE);
  const result = runBounded(process.execPath, [
    "--no-warnings", join(dir, "probe.mjs"), pathToFileURL(INSTALLER).href, dir, join(dir, "mark.cjs"),
  ], 60_000);
  if (result.status !== 0) throw new Error(`probe exited ${result.status}: ${result.stderr.slice(0, 2_000)}`);
  report = JSON.parse(result.stdout) as ProbeReport;
  return report;
}

function outcomesStartingWith(prefix: string): Outcome[] {
  return probe().outcomes.filter(outcome => outcome.label.startsWith(prefix));
}

function expectRefused(outcomes: Outcome[]): void {
  for (const outcome of outcomes) {
    expect(outcome.error?.name, outcome.label).toBe("UnboundedChildProcessError");
    expect(outcome.started, `${outcome.label} started a child`).toBe(false);
  }
}

describe("installChildGuard (src/test/child-guard.ts) in a fresh node process", () => {
  it("refuses each synchronous child API without a timeout on every import route, and starts no child", () => {
    const outcomes = outcomesStartingWith("unbounded ");
    const expected = ROUTES.flatMap(route => SYNC_NAMES.map(name => `unbounded ${route}.${name}`));
    expect(outcomes.map(outcome => outcome.label)).toEqual([...expected, "unbounded reexport.execSync"]);
    expectRefused(outcomes);
    for (const outcome of outcomes) {
      const name = outcome.label.split(".").pop() as string;
      expect(outcome.error?.message, outcome.label).toContain(name);
      expect(outcome.error?.message, outcome.label).toContain(process.execPath);
    }
  }, 60_000);

  it("finds the options in every overload and refuses each one without a timeout", () => {
    const outcomes = outcomesStartingWith("overload ");
    expect(outcomes).toHaveLength(8);
    expectRefused(outcomes);
  }, 60_000);

  it("refuses a timeout of 0, a negative, NaN, Infinity, a fraction and a string", () => {
    const outcomes = outcomesStartingWith("bad timeout ");
    expect(outcomes).toHaveLength(BAD_TIMEOUTS.length * SYNC_NAMES.length);
    expectRefused(outcomes);
  }, 60_000);

  it("passes a call with a valid timeout through to the original, which runs the child", () => {
    const outcomes = outcomesStartingWith("bounded ");
    expect(outcomes).toHaveLength(6);
    for (const outcome of outcomes) {
      expect(outcome.error, outcome.label).toBeNull();
      expect(outcome.started, `${outcome.label} did not run`).toBe(true);
    }
  }, 60_000);

  it("wraps once when it is installed twice", () => {
    const { firstInstall, secondInstall, sameAfterSecond } = probe();
    expect(firstInstall).toBe(true);
    expect(secondInstall).toBe(false);
    expect(sameAfterSecond).toBe(true);
  }, 60_000);
});

describe("the vitest worker", () => {
  it("has the guard installed by vitest.setup.ts, so an unbounded call throws and starts no child", async () => {
    const marker = join(dir, "worker-marker");
    const command = `"${process.execPath}" -e "require('fs').writeFileSync(process.argv[1], 'x')" "${marker}"`;
    const viaRequire = createRequire(import.meta.url)(`node:${childModule}`) as ChildApi;
    expect(() => viaRequire.execSync(command)).toThrow(expect.objectContaining({ name: "UnboundedChildProcessError" }));
    const viaImport = (await import(/* @vite-ignore */ `node:${childModule}`)) as ChildApi;
    expect(() => viaImport.execSync(command)).toThrow(expect.objectContaining({ name: "UnboundedChildProcessError" }));
    expect(existsSync(marker)).toBe(false);
  });
});
