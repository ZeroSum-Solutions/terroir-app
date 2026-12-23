// The browser half of `pnpm verify:phase` (verify-phase.mjs): which e2e files may run
// against the stack, the Playwright child, its teardown and its report.
//
// An e2e run is held to run-level checks, not per-request ones. The fixture's own
// writes keep the guarded transport and the one-run marker, but the app server and
// the browser send their requests without either. What holds instead: an exact list
// of admitted files, the stack lock for the whole run, the stack checks before it, the
// same containers and cluster after it (assertStackUnchanged in live-stack.mjs), an app
// server Playwright starts itself on 3140, a browser that reaches only that address
// (playwright.config.ts), and nothing left on the port afterwards.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { probeAppPort } from "./dev-local.mjs";

/** The only e2e files admitted to the stack; playwright.config.ts matches the same three. */
export const BROWSER_SPECS = Object.freeze([
  "e2e/pilot-scope.test.ts",
  "e2e/pilot-receiving.test.ts",
  "e2e/pilot-proposal-receiving.test.ts",
]);

/** The bound on one browser run, and how long Playwright gets to clean up once told to stop. */
export const BROWSER_TIMEOUT_MS = 15 * 60 * 1000;
export const TEARDOWN_GRACE_MS = 45 * 1000;
const TREE_SAMPLE_MS = 2_000;
/** Another checkout's port test (dev-local.test.mjs) can hold the port for a few seconds. */
const PORT_FREE_MS = 10_000;
const APP = new URL(CANDIDATE.app);
const FIND_LISTENER = `lsof -nP -iTCP:${APP.port}`;

/** `arg` is what the caller typed: any other spelling of an admitted path is refused too. */
export function admitBrowserSpec(arg) {
  if (!BROWSER_SPECS.includes(arg)) {
    throw new Error(`REFUSING: ${arg} is not an admitted browser spec. Only these run against the stack, named exactly: ${BROWSER_SPECS.join(", ")} (docs/runbooks/local-stack.md).`);
  }
  return arg;
}

/** A JSON report, or null when the runner wrote none that parses. */
export function readReport(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Playwright JSON report -> counts. Flaky and expected-failure tests are failures, and so is a file nobody named. */
export function analyzePlaywright(report, paths, projects = [], exitStatus = 0) {
  let passed = 0, failed = 0, skipped = 0;
  const perPath = new Map(paths.map((path) => [path, 0]));
  const perProject = new Map(projects.map((project) => [project, 0]));
  const unexpected = new Set();
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = `e2e/${String(spec.file ?? suite.file ?? "").replace(/^\.?\//, "")}`;
      if (!perPath.has(file)) unexpected.add(file);
      for (const test of spec.tests ?? []) {
        if (test.status === "skipped") skipped += 1;
        else if (test.status === "expected" && test.expectedStatus === "passed") {
          passed += 1;
          if (perPath.has(file)) perPath.set(file, perPath.get(file) + 1);
          if (perProject.has(test.projectName)) perProject.set(test.projectName, perProject.get(test.projectName) + 1);
        } else failed += 1; // unexpected, flaky, or a test that is expected to fail
      }
    }
    for (const child of suite.suites ?? []) walk(child);
  };
  for (const suite of report.suites ?? []) walk(suite);
  failed += (report.errors ?? []).length + unexpected.size;
  if (exitStatus !== 0 && failed === 0) failed = 1;
  const missing = [...perPath, ...[...perProject].map(([project, n]) => [`--project=${project}`, n])]
    .filter(([, n]) => n === 0).map(([name]) => name);
  return { passed, failed, skipped, missing, ...(unexpected.size ? { note: `ran files that were not named: ${[...unexpected].join(", ")}` } : {}) };
}

/** Every process as pid, parent, group and start time. Never its arguments or environment. */
export function processTable() {
  const result = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,lstart="], { encoding: "utf8", timeout: 10_000, killSignal: "SIGKILL" });
  if (result.status !== 0) throw new Error("the process list could not be read");
  return result.stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S.*?)\s*$/.exec(line);
    return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), started: match[4] }] : [];
  });
}

const identity = (row) => `${row.pid} ${row.started}`;

/**
 * Remembers `root` and everything seen under it. A web server Playwright started is
 * reparented when Playwright dies, so a walk made afterwards would miss it; one
 * recorded earlier is still known, by pid and start time so a reused pid never matches.
 */
export function trackTree(root, table = processTable) {
  const known = new Map();
  const sample = () => {
    const rows = table();
    const byPid = new Map(rows.map((row) => [row.pid, row]));
    const ours = new Set([...known.values()].map((row) => row.pid));
    const alive = new Set(rows.filter((row) => (known.size === 0 ? row.pid === root : known.has(identity(row)))).map((row) => row.pid));
    // A group outlives its leader: one led by a remembered pid is ours unless a stranger now holds that pid.
    const ourGroup = (pgid) => alive.has(pgid) || (ours.has(pgid) && !byPid.has(pgid));
    for (let grew = true; grew;) {
      grew = false;
      for (const row of rows) {
        if (!alive.has(row.pid) && (alive.has(row.ppid) || ourGroup(row.pgid))) { alive.add(row.pid); grew = true; }
      }
    }
    const members = rows.filter((row) => alive.has(row.pid));
    for (const row of members) known.set(identity(row), row);
    return members.map((row) => row.pid);
  };
  return { sample };
}

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Null when nothing holds the app's port, else why not, asked until `within` ms have passed. */
export async function appPortHeld({ within = PORT_FREE_MS, probe = probeAppPort } = {}) {
  const until = Date.now() + within;
  for (;;) {
    try {
      await probe(Number(APP.port), APP.hostname);
      return null;
    } catch (error) {
      if (Date.now() >= until) return String(error.code ?? error.message);
      await wait(250);
    }
  }
}

/** SIGKILL for each pid; one that is already gone is fine. */
function killAll(pids) {
  for (const pid of pids) {
    try { process.kill(pid, "SIGKILL"); } catch (error) { if (error.code !== "ESRCH") throw error; }
  }
}

/**
 * Runs one child to its end and leaves nothing of it behind. The child leads its own
 * process group, so a Ctrl-C in the terminal reaches only this runner, which passes on
 * one SIGINT: Playwright then runs the suites' cleanup and stops its web server. That
 * happens when `timeout` passes or `signal` aborts. Whatever is still alive after
 * `grace`, or after the child has gone, is killed by pid. Resolves with the exit status;
 * rejects when the run was stopped or timed out.
 */
export async function superviseChild(command, args, { env, timeout = BROWSER_TIMEOUT_MS, grace = TEARDOWN_GRACE_MS, signal, log = console.log, stdio = ["ignore", "inherit", "inherit"] }) {
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > BROWSER_TIMEOUT_MS) {
    throw new Error(`superviseChild() refuses timeout ${String(timeout)}: a run needs a whole number of ms from 1 to ${BROWSER_TIMEOUT_MS}`);
  }
  if (signal?.aborted) throw new Error(`interrupted: stopped by ${signal.reason} before the browser run started`);
  const child = spawn(command, args, { cwd: REPO_ROOT, env, stdio, detached: true });
  let ended = false;
  const exit = new Promise((resolve) => {
    child.once("error", (error) => { ended = true; resolve({ error }); });
    child.once("exit", (status, by) => { ended = true; resolve({ status, by }); });
  });
  const tree = child.pid === undefined ? null : trackTree(child.pid);
  // Sampling only helps the kill below: a failed read is tried again at the next one.
  const sample = () => { try { tree?.sample(); } catch { /* next sample */ } };
  sample();
  const sampler = setInterval(sample, TREE_SAMPLE_MS);
  let graceTimer;
  let why;
  let stop;
  const stopped = new Promise((resolve) => { stop = (reason) => { why ??= reason; resolve(); }; });
  const timer = setTimeout(() => stop(`timed out after ${timeout} ms`), timeout);
  const onAbort = () => stop(`was stopped by ${signal.reason}`);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await Promise.race([exit, stopped]);
    if (!ended) {
      log(`verify:phase browser: the run ${why}; asking Playwright to clean up (up to ${grace} ms)`);
      sample();
      child.kill("SIGINT");
      await Promise.race([exit, new Promise((resolve) => { graceTimer = setTimeout(resolve, grace); })]);
    }
    let left = [];
    try {
      left = tree ? tree.sample() : [];
    } catch (error) {
      log(`verify:phase browser: ${error.message}; only the run's own process is killed`);
      if (!ended) child.kill("SIGKILL");
    }
    if (left.length) {
      log(`verify:phase browser: killing ${left.length} process(es) the run left behind`);
      killAll(left);
    }
    const { status, by, error } = await exit;
    if (error) throw new Error(`the browser run could not start: ${error.message}`);
    if (why) throw new Error(`interrupted: the browser run ${why}`);
    if (by) throw new Error(`interrupted: the browser run was stopped by ${by}`);
    return status ?? 1;
  } finally {
    clearTimeout(timer);
    clearTimeout(graceTimer);
    clearInterval(sampler);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Playwright's own CLI, run by this Node: no package-manager layer sits between it and the signal. */
const PLAYWRIGHT_CLI = join(REPO_ROOT, "node_modules/@playwright/test/cli.js");

/**
 * One Playwright run of admitted specs. The port must be free before it, so the app
 * under test is the one Playwright starts, and free after it however the run ended.
 */
export async function runPlaywright({ paths, projects, env, out, signal, timeout, supervise = superviseChild, portHeld = appPortHeld }) {
  paths.forEach(admitBrowserSpec);
  const before = await portHeld();
  if (before) {
    throw new Error(`REFUSING: ${APP.host} is already in use (${before}). The browser run starts its own app server there. Find what holds it with: ${FIND_LISTENER}`);
  }
  const file = join(out, "playwright.json");
  const args = [PLAYWRIGHT_CLI, "test", ...paths, ...projects.map((project) => `--project=${project}`), "--reporter=list,json,./e2e/no-skips-reporter.ts"];
  let code;
  let failure;
  try {
    code = await supervise(process.execPath, args, { env: { ...env, PLAYWRIGHT_JSON_OUTPUT_NAME: file }, signal, ...(timeout === undefined ? {} : { timeout }) });
  } catch (error) {
    failure = error;
  }
  const after = await portHeld();
  if (after) {
    throw new Error(`${failure ? `${failure.message}; and ` : ""}${APP.host} is still in use after the browser run (${after}). Find what holds it with: ${FIND_LISTENER}`);
  }
  console.log(`verify:phase browser: nothing listens on ${APP.host} after the run`);
  if (failure) throw failure;
  const report = readReport(file);
  if (!report) return { passed: 0, failed: 1, skipped: 0, missing: [], note: `playwright wrote no report (exit ${code})` };
  return analyzePlaywright(report, paths, projects, code);
}

/**
 * The check after the run: a throw from `check` is one failure of `result`, so the
 * run cannot end `ok`, and it is printed at once because the run may already be failing.
 */
export function failOnStackChange(result, check, report = console.error) {
  try {
    check();
    return true;
  } catch (error) {
    report(error.message);
    if (result) {
      result.failed += 1;
      result.note = [result.note, "the stack changed during the run"].filter(Boolean).join("; ");
    }
    return false;
  }
}

const SIGNALS = Object.freeze({ SIGHUP: 129, SIGINT: 130, SIGTERM: 143 });

/** Turns the first stop signal into an abort instead of an exit, so teardown finishes before the lock is released. */
export function holdSignals(target = process) {
  const controller = new AbortController();
  const handlers = Object.keys(SIGNALS).map((name) => [name, () => controller.abort(name)]);
  for (const [name, handler] of handlers) target.on(name, handler);
  return {
    signal: controller.signal,
    /** The exit code a stopped run ends with, or 1. */
    exitCode: () => SIGNALS[controller.signal.reason] ?? 1,
    release: () => { for (const [name, handler] of handlers) target.removeListener(name, handler); },
  };
}
