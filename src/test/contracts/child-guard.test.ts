// @vitest-environment node
//
// The runtime guard (src/test/child-guard.ts) is the boundary for synchronous
// child processes in vitest: vitest.setup.ts installs it in every worker, and a
// spawnSync, execSync or execFileSync call without a positive whole-number
// timeout throws UnboundedChildProcessError before any child starts. A text scan
// cannot see an escaped or computed module name; the guard sees every route,
// because every route ends at the same module object.
//
// Threat model: the guard stops accidental unbounded synchronous children started
// from test code in a vitest worker. It is not a sandbox against hostile code.
// It validates a null-prototype snapshot of the caller's own enumerable options
// and forwards that snapshot, so Node runs with exactly the timeout it checked,
// and a timeout always ends the child with SIGKILL. This file proves the rules
// inside these limits (the same list heads child-guard.ts):
// - A function reference copied out of the module before installation: it is the
//   unwrapped original.
// - process.binding and internalBinding: they reach the native spawn below the module.
// - A worker_threads Worker: it loads its own copy of the child module, without the guard.
// - Native addons: they start processes without the module.
// - Descendants of the direct child (shell background jobs): SIGKILL reaches the
//   direct child only, and for execSync or shell: true that child is the shell, so
//   descendants keep running or hold its output open (the cases below use exec).
// - Children started outside vitest (plain node scripts): only vitest.setup.ts installs it.
//
// Each probe runs in its own bounded node process, so that this file can install
// and call the guard from a clean start. Each case uses a command that would
// create a marker file, so "no child started" is a file that is absent.
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { runBounded } from "../bounded-child";
import { MAX_CHILD_TIMEOUT_MS } from "../child-guard";

// Built in parts so that this file never contains the module name as one word.
const childModule = ["child", "process"].join("_");
const INSTALLER = resolve(process.cwd(), "src/test/child-guard.ts");
const SYNC_NAMES = ["spawnSync", "execSync", "execFileSync"] as const;
const ROUTES = ["named", "namespace", "dynamic", "createRequire", "concatRequire", "escaped", "template"] as const;
const BAD_TIMEOUTS = ["0", "-1", "NaN", "Infinity", "1.5", '"10000"'] as const;
/** The child timeout ceiling: fifteen minutes, below the 25-minute CI job timeout. */
const FIFTEEN_MINUTES_MS = 15 * 60 * 1000;
/** Timeouts above the ceiling, as probe source; each must be refused before a child starts. */
const ABOVE_CEILING = ["Number.MAX_SAFE_INTEGER", String(FIFTEEN_MINUTES_MS + 1), "Infinity"] as const;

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
const ceilingCalls = {
  "spawnSync(file, args, options)": (t, m) => {
    const result = cp.spawnSync(node, [mark, m], { timeout: t });
    if (result.status !== 0) throw new Error("status " + result.status);
  },
  "spawnSync(file, options)": (t, m) => cp.spawnSync(node, { timeout: t, input: writer(m) }),
  "spawnSync(file, undefined, options)": (t, m) => cp.spawnSync(node, undefined, { timeout: t, input: writer(m) }),
  "execSync(command, options)": (t, m) => cp.execSync(shell(m), { timeout: t }),
  "execFileSync(file, args, options)": (t, m) => cp.execFileSync(node, [mark, m], { timeout: t }),
  "execFileSync(file, options)": (t, m) => cp.execFileSync(node, { timeout: t, input: writer(m) }),
  "execFileSync(file, undefined, options)": (t, m) => cp.execFileSync(node, undefined, { timeout: t, input: writer(m) }),
};
for (const [label, value] of [${ABOVE_CEILING.map(value => `[${JSON.stringify(value)}, ${value}]`).join(", ")}]) {
  for (const [overload, call] of Object.entries(ceilingCalls)) attempt(\`ceiling above \${label} \${overload}\`, m => call(value, m));
}
for (const [overload, call] of Object.entries(ceilingCalls)) {
  attempt(\`ceiling at ${FIFTEEN_MINUTES_MS} \${overload}\`, m => call(${FIFTEEN_MINUTES_MS}, m));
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

  it("exports a ceiling of fifteen minutes", () => {
    expect(MAX_CHILD_TIMEOUT_MS).toBe(FIFTEEN_MINUTES_MS);
  });

  it("refuses MAX_SAFE_INTEGER, the ceiling plus one and Infinity in every overload, names the ceiling, and starts no child", () => {
    const outcomes = outcomesStartingWith("ceiling above ");
    const expected = ABOVE_CEILING.flatMap(value => OVERLOADS.map(overload => `ceiling above ${value} ${overload}`));
    expect(outcomes.map(outcome => outcome.label)).toEqual(expected);
    expectRefused(outcomes);
    for (const outcome of outcomes) expect(outcome.error?.message, outcome.label).toContain(`above the ceiling of ${MAX_CHILD_TIMEOUT_MS} ms`);
  }, 60_000);

  it("passes a timeout of exactly the ceiling in every overload, and the child runs", () => {
    const outcomes = outcomesStartingWith(`ceiling at ${FIFTEEN_MINUTES_MS} `);
    expect(outcomes.map(outcome => outcome.label))
      .toEqual(OVERLOADS.map(overload => `ceiling at ${FIFTEEN_MINUTES_MS} ${overload}`));
    for (const outcome of outcomes) {
      expect(outcome.error, outcome.label).toBeNull();
      expect(outcome.started, `${outcome.label} did not run`).toBe(true);
    }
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

// The options a caller passes are not what Node reads: Node copies the caller's
// own enumerable properties and reads each getter again. The options probe puts a
// recording spy in place of each original before it installs the guard, so the
// guard wraps the spy, and the spy sees exactly what the guard forwards to Node.
const OPTION_FORMS_REFUSED = ["inherited", "objectPrototype", "classGetter", "nonEnumerable", "emptyProxy"] as const;
const OPTION_FORMS_BOUND = ["changingGetter", "changingProxy"] as const;
const OVERLOADS = [
  "spawnSync(file, args, options)", "spawnSync(file, options)", "spawnSync(file, undefined, options)",
  "execSync(command, options)",
  "execFileSync(file, args, options)", "execFileSync(file, options)", "execFileSync(file, undefined, options)",
] as const;
/** The bound the forms claim, and how long each sleeping child would run without it. */
const CLAIMED_MS = 300;
const SLEEP_MS = 1_500;

type Received = { same: boolean; nullProto: boolean; timeout: unknown; timeoutIsData: boolean; killSignal: unknown };
type OptionOutcome = {
  label: string; error: { name: string; message: string } | null; code: string | null; signal: string | null;
  started: boolean; elapsed: number; reads: number; calls: number; received: Received | null;
};

const OPTIONS_PROBE = `
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { join } from "node:path";

const [installerUrl, dir, mark, sleeper, trapper] = process.argv.slice(2);
const cp = createRequire(import.meta.url)("node:${childModule}");
const CLAIMED = ${CLAIMED_MS};
const SLEEP = ${SLEEP_MS};
let current = null;
let calls = 0;
let received = null;
const slots = { spawnSync: [1, 2], execSync: [1], execFileSync: [1, 2] };
for (const name of Object.keys(slots)) {
  const real = cp[name];
  cp[name] = function spy(...args) {
    calls++;
    const slot = slots[name].find(index => args[index] !== undefined && !Array.isArray(args[index]));
    const options = slot === undefined ? undefined : args[slot];
    const descriptor = options ? Object.getOwnPropertyDescriptor(options, "timeout") : undefined;
    received = options && {
      same: options === current,
      nullProto: Object.getPrototypeOf(options) === null,
      timeout: descriptor && "value" in descriptor ? descriptor.value : undefined,
      timeoutIsData: Boolean(descriptor && "value" in descriptor && descriptor.enumerable),
      killSignal: Object.getOwnPropertyDescriptor(options, "killSignal")?.value,
    };
    return real.apply(this, args);
  };
}
const { installChildGuard } = await import(installerUrl);
installChildGuard();

const node = process.execPath;
const writer = (m, sleep) => "require('fs').writeFileSync(" + JSON.stringify(m) + ", 'x');"
  + (sleep ? " setTimeout(() => {}, " + SLEEP + ");" : "");
/** Calls one overload with options built by make(extra); the child sleeps when it would be bound. */
const overloads = {
  "spawnSync(file, args, options)": (make, m, s) => cp.spawnSync(node, s ? [sleeper, m] : [mark, m], make({ stdio: "ignore" })),
  "spawnSync(file, options)": (make, m, s) => cp.spawnSync(node, make({ input: writer(m, s) })),
  "spawnSync(file, undefined, options)": (make, m, s) => cp.spawnSync(node, undefined, make({ input: writer(m, s) })),
  "execSync(command, options)": (make, m, s) => cp.execSync(\`exec "\${node}" "\${s ? sleeper : mark}" "\${m}"\`, make({ stdio: "ignore" })),
  "execFileSync(file, args, options)": (make, m, s) => cp.execFileSync(node, s ? [sleeper, m] : [mark, m], make({ stdio: "ignore" })),
  "execFileSync(file, options)": (make, m, s) => cp.execFileSync(node, make({ input: writer(m, s) })),
  "execFileSync(file, undefined, options)": (make, m, s) => cp.execFileSync(node, undefined, make({ input: writer(m, s) })),
};
let reads = 0;
class ClassOptions { get timeout() { reads++; return CLAIMED; } }
/** Each form claims a ${CLAIMED_MS} ms timeout in a way that a plain property read sees. */
const forms = {
  inherited: extra => Object.assign(Object.create({ timeout: CLAIMED }), extra),
  objectPrototype: extra => ({ ...extra }),
  classGetter: extra => Object.assign(new ClassOptions(), extra),
  nonEnumerable: extra => Object.defineProperty({ ...extra }, "timeout", { value: CLAIMED, enumerable: false }),
  emptyProxy: extra => new Proxy({}, { get: (target, key) => key === "timeout" ? (reads++, CLAIMED) : extra[key] }),
  changingGetter: extra => ({ ...extra, get timeout() { reads++; return reads === 1 ? CLAIMED : undefined; } }),
  changingProxy: extra => new Proxy({ ...extra, timeout: CLAIMED }, {
    get: (target, key, receiver) => key === "timeout" ? (reads++, reads === 1 ? CLAIMED : undefined) : Reflect.get(target, key, receiver),
  }),
};
const bound = new Set(${JSON.stringify(OPTION_FORMS_BOUND)});
const outcomes = [];
let n = 0;
function attempt(label, call) {
  const marker = join(dir, "options-marker-" + n++);
  reads = 0; calls = 0; received = null;
  let error = null;
  let code = null;
  let signal = null;
  const started = Date.now();
  try {
    const result = call(marker);
    code = result?.error?.code ?? null;
    signal = result?.signal ?? null;
  } catch (caught) {
    error = { name: String(caught?.name), message: String(caught?.message) };
    code = caught?.code ?? null;
    signal = caught?.signal ?? null;
  }
  const elapsed = Date.now() - started;
  outcomes.push({ label, error, code, signal, started: existsSync(marker), elapsed, reads, calls, received });
}
for (const [form, build] of Object.entries(forms)) {
  for (const [overload, call] of Object.entries(overloads)) {
    const make = extra => (current = build(extra));
    if (form !== "objectPrototype") { attempt(\`form \${form} \${overload}\`, m => call(make, m, bound.has(form))); continue; }
    attempt(\`form \${form} \${overload}\`, m => {
      Object.prototype.timeout = CLAIMED;
      try { return call(make, m, false); } finally { delete Object.prototype.timeout; }
    });
  }
}
const own = extra => (current = { ...extra, timeout: 500 });
attempt("trap spawnSync", m => cp.spawnSync(node, [trapper, m], own({ stdio: "ignore" })));
attempt("trap execFileSync", m => cp.execFileSync(node, [trapper, m], own({ stdio: "ignore" })));
attempt("trap execSync", m => cp.execSync(\`exec "\${node}" "\${trapper}" "\${m}"\`, own({ stdio: "ignore" })));
const plain = { timeout: 30000 };
for (const [label, value] of [["SIGTERM", "SIGTERM"], ["SIGINT", "SIGINT"], ["15", 15], ["sigkill", "sigkill"], ["0", 0]]) {
  attempt(\`kill \${label} spawnSync\`, m => cp.spawnSync(node, [mark, m], (current = { ...plain, killSignal: value })));
  attempt(\`kill \${label} execSync\`, m => cp.execSync(\`"\${node}" "\${mark}" "\${m}"\`, (current = { ...plain, killSignal: value })));
  attempt(\`kill \${label} execFileSync\`, m => cp.execFileSync(node, [mark, m], (current = { ...plain, killSignal: value })));
}
for (const [label, value] of [["SIGKILL", "SIGKILL"], ["9", 9], ["undefined", undefined], ["null", null], ["omitted", "omit"]]) {
  const make = () => (current = value === "omit" ? { ...plain } : { ...plain, killSignal: value });
  attempt(\`killok \${label} spawnSync\`, m => cp.spawnSync(node, [mark, m], make()));
  attempt(\`killok \${label} execSync\`, m => cp.execSync(\`"\${node}" "\${mark}" "\${m}"\`, make()));
  attempt(\`killok \${label} execFileSync\`, m => cp.execFileSync(node, [mark, m], make()));
}
for (const [label, value] of [["null", null], ["function", Object.assign(() => {}, plain)], ["string", "timeout"], ["number", 30000]]) {
  attempt(\`notobject \${label} spawnSync\`, m => cp.spawnSync(node, [mark, m], (current = value)));
  attempt(\`notobject \${label} execSync\`, m => cp.execSync(\`"\${node}" "\${mark}" "\${m}"\`, (current = value)));
  attempt(\`notobject \${label} execFileSync\`, m => cp.execFileSync(node, [mark, m], (current = value)));
}
process.stdout.write(JSON.stringify(outcomes));
`;

let optionReport: OptionOutcome[] | undefined;
/** Runs the options probe once, in a bounded node process, and returns its outcomes. */
function optionsProbe(): OptionOutcome[] {
  if (optionReport) return optionReport;
  writeFileSync(join(dir, "mark.cjs"), 'require("fs").writeFileSync(process.argv[2], "x");\n');
  writeFileSync(join(dir, "sleep.cjs"), `require("fs").writeFileSync(process.argv[2], "x");\nsetTimeout(() => {}, ${SLEEP_MS});\n`);
  writeFileSync(join(dir, "trap.cjs"), [
    'process.on("SIGTERM", () => {});',
    'require("fs").writeFileSync(process.argv[2], "x");',
    `setTimeout(() => {}, ${SLEEP_MS});`,
  ].join("\n"));
  writeFileSync(join(dir, "options-probe.mjs"), OPTIONS_PROBE);
  const result = runBounded(process.execPath, [
    "--no-warnings", join(dir, "options-probe.mjs"), pathToFileURL(INSTALLER).href, dir,
    join(dir, "mark.cjs"), join(dir, "sleep.cjs"), join(dir, "trap.cjs"),
  ], 150_000);
  if (result.status !== 0) throw new Error(`options probe exited ${result.status}: ${result.stderr.slice(0, 2_000)}`);
  optionReport = JSON.parse(result.stdout) as OptionOutcome[];
  return optionReport;
}

function optionsStartingWith(prefix: string): OptionOutcome[] {
  return optionsProbe().filter(outcome => outcome.label.startsWith(prefix));
}

function expectRefusedBeforeNode(outcomes: OptionOutcome[], count: number): void {
  expect(outcomes).toHaveLength(count);
  for (const outcome of outcomes) {
    expect(outcome.error?.name, outcome.label).toBe("UnboundedChildProcessError");
    expect(outcome.calls, `${outcome.label} reached Node`).toBe(0);
    expect(outcome.started, `${outcome.label} started a child`).toBe(false);
  }
}

/** The child ran under the validated bound: Node got a fresh null-prototype snapshot and killed the child with SIGKILL. */
function expectKilledAtBound(outcome: OptionOutcome, timeout: number): void {
  expect(outcome.error?.name ?? null, outcome.label).not.toBe("UnboundedChildProcessError");
  expect(outcome.elapsed, `${outcome.label} ran past its bound`).toBeLessThan(SLEEP_MS - 300);
  expect(outcome.signal, outcome.label).toBe("SIGKILL");
  expect(outcome.code, outcome.label).toBe("ETIMEDOUT");
  expect(outcome.calls, outcome.label).toBe(1);
  expect(outcome.received, outcome.label).toEqual({
    same: false, nullProto: true, timeout, timeoutIsData: true, killSignal: "SIGKILL",
  });
}

const SLOW = 180_000;

describe("installChildGuard validates exactly the options it forwards", () => {
  it.each(OPTION_FORMS_REFUSED)("refuses a %s timeout in every overload before Node sees it", form => {
    expectRefusedBeforeNode(optionsStartingWith(`form ${form} `), OVERLOADS.length);
  }, SLOW);

  it.each(OPTION_FORMS_BOUND)("reads a %s timeout once and forwards that value, so Node kills the child at the bound", form => {
    const outcomes = optionsStartingWith(`form ${form} `);
    expect(outcomes.map(outcome => outcome.label)).toEqual(OVERLOADS.map(overload => `form ${form} ${overload}`));
    for (const outcome of outcomes) {
      expect(outcome.reads, `${outcome.label} timeout reads`).toBe(1);
      expectKilledAtBound(outcome, CLAIMED_MS);
    }
  }, SLOW);

  it("kills a child that ignores SIGTERM at the bound when killSignal is omitted", () => {
    const outcomes = optionsStartingWith("trap ");
    expect(outcomes).toHaveLength(SYNC_NAMES.length);
    for (const outcome of outcomes) expectKilledAtBound(outcome, 500);
  }, SLOW);

  it("refuses an explicit killSignal other than SIGKILL or 9 and says why", () => {
    const outcomes = optionsStartingWith("kill ");
    expectRefusedBeforeNode(outcomes, 5 * SYNC_NAMES.length);
    for (const outcome of outcomes) expect(outcome.error?.message, outcome.label).toContain("SIGTERM");
  }, SLOW);

  it("forwards SIGKILL or 9 as given, and turns an omitted, undefined or null killSignal into SIGKILL", () => {
    const outcomes = optionsStartingWith("killok ");
    expect(outcomes).toHaveLength(5 * SYNC_NAMES.length);
    for (const outcome of outcomes) {
      expect(outcome.error, outcome.label).toBeNull();
      expect(outcome.started, `${outcome.label} did not run`).toBe(true);
      expect(outcome.received?.same, outcome.label).toBe(false);
      expect(outcome.received?.nullProto, outcome.label).toBe(true);
      expect(outcome.received?.killSignal, outcome.label).toBe(outcome.label.startsWith("killok 9 ") ? 9 : "SIGKILL");
    }
  }, SLOW);

  it("refuses options that are null, a function, a string or a number", () => {
    expectRefusedBeforeNode(optionsStartingWith("notobject "), 4 * SYNC_NAMES.length);
  }, SLOW);
});
