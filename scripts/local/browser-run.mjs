// The browser half of `pnpm verify:phase` (verify-phase.mjs): which e2e files may run
// against the stack, the Playwright child, its teardown and its report.
//
// An e2e run is held to run-level checks, not per-request ones. The fixture's own
// writes keep the guarded transport and the one-run marker, but the app server and
// the browser send their requests without either. What holds instead: an exact list
// of admitted files, the stack lock for the whole run, the stack checks before it, the
// same containers and cluster after it (assertStackUnchanged in live-stack.mjs), an app
// server Playwright starts itself on 3140, a browser that reaches only that address
// (playwright.config.ts), and nothing the run started left alive (./process-tree.mjs). While
// that is not confirmed the stack lock stays.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { probeAppPort } from "./dev-local.mjs";
import { TREE_GONE_MS, endTree, orphanFinder, portListeners, processTable, trackTree, workingDirectory } from "./process-tree.mjs";

/** The only e2e files admitted to the stack; playwright.config.ts matches the same ones. */
export const BROWSER_SPECS = Object.freeze([
  "e2e/pilot-scope.test.ts",
  "e2e/pilot-receiving.test.ts",
  "e2e/pilot-proposal-receiving.test.ts",
  "e2e/pilot-people.test.ts",
  "e2e/pilot-safety.test.ts",
  "e2e/pilot-wines.test.ts",
  "e2e/pilot-storage.test.ts",
  "e2e/pilot-inbox.test.ts",
  "e2e/pilot-clubs.test.ts",
  "e2e/pilot-market.test.ts",
  "e2e/pilot-feed.test.ts",
  "e2e/pilot-producers.test.ts",
  "e2e/pilot-readers.test.ts",
  "e2e/pilot-learn.test.ts",
]);

/** The bound on one browser run, and how long Playwright gets to clean up once told to stop. */
export const BROWSER_TIMEOUT_MS = 15 * 60 * 1000;
export const TEARDOWN_GRACE_MS = 45 * 1000;
/** Playwright starts the app server in the first seconds; a crash there must not outrun the samples. */
const START_SAMPLE_MS = 200;
const START_PHASE_MS = 60_000;
const TREE_SAMPLE_MS = 2_000;
/** Another checkout's port test (dev-local.test.mjs) can hold the port for a few seconds. */
const PORT_FREE_MS = 10_000;
/** After a run the port must stay free this long: a server that was still starting would bind it late. */
export const PORT_SETTLE_MS = 3_000;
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

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * Null when nothing holds the app's port, else why not. A held port is asked again until
 * `within` ms have passed; a free one must stay free for `settle` ms without a break.
 */
export async function appPortHeld({ within = PORT_FREE_MS, settle = 0, probe = probeAppPort } = {}) {
  const until = Date.now() + within;
  let freeSince;
  for (;;) {
    try {
      await probe(Number(APP.port), APP.hostname);
      freeSince ??= Date.now();
      if (Date.now() - freeSince >= settle) return null;
    } catch (error) {
      freeSince = undefined;
      if (Date.now() >= until) return String(error.code ?? error.message);
    }
    await wait(Math.min(250, settle || 250));
  }
}

/**
 * Whether the listener on the app's port is this checkout's app server. Another checkout's
 * port test binds it too, and is no reason to keep the lock; a listener that cannot be
 * placed keeps the lock too, but is only `unsure`. Returns what `stillRunning` holds, or undefined.
 */
export function appPortHolder({ listeners = portListeners, directory = workingDirectory } = {}) {
  try {
    const at = listeners(Number(APP.port)).map((pid) => [pid, directory(pid)]);
    const pick = (where) => at.filter(([, directoryOf]) => directoryOf === where).map(([pid]) => pid);
    const found = { pids: pick(REPO_ROOT), unsure: pick(null) };
    return found.pids.length + found.unsure.length ? found : undefined;
  } catch (error) {
    return { pids: [], reason: error.message };
  }
}

/** Joins what the port check and the supervisor each found; undefined when neither found anything. */
export function mergeStillRunning(...parts) {
  const found = parts.filter(Boolean);
  if (found.length === 0) return undefined;
  const all = (key) => [...new Set(found.flatMap((part) => part[key] ?? []))];
  const pids = all("pids");
  return {
    pids, unsure: all("unsure").filter((pid) => !pids.includes(pid)), groups: all("groups"),
    reason: [...new Set(found.map((part) => part.reason).filter(Boolean))].join("; ") || undefined,
  };
}

/** What may still be alive, in words. Only `pids` are confirmed to be the run's. */
function survivors({ pids, unsure = [], groups = [] }) {
  return [
    ...(pids.length ? [`pid ${pids.join(", ")} may still be running`] : []),
    ...(unsure.length ? [`pid ${unsure.join(", ")} is alive and could not be identified`] : []),
    ...groups.map((group) => `process group ${group} may still have members`),
  ].join(", ");
}

/**
 * Runs one child to its end and leaves nothing of it behind. The child leads its own
 * process group, so a Ctrl-C in the terminal reaches only this runner, which passes on
 * one SIGINT: Playwright then runs the suites' cleanup and stops its web server. That
 * happens when `timeout` passes or `signal` aborts. Whatever is still alive after
 * `grace`, or after the child has gone, is killed by pid. Resolves with the exit status;
 * rejects when the run was stopped or timed out. When not everything is confirmed gone it
 * rejects with `stillRunning` ({ pids, unsure, groups, reason }), and the caller must keep the stack lock.
 */
export async function superviseChild(command, args, {
  env, timeout = BROWSER_TIMEOUT_MS, grace = TEARDOWN_GRACE_MS, signal, log = console.log, stdio = ["ignore", "inherit", "inherit"],
  table = processTable, finder = orphanFinder, end = endTree,
}) {
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > BROWSER_TIMEOUT_MS) {
    throw new Error(`superviseChild() refuses timeout ${String(timeout)}: a run needs a whole number of ms from 1 to ${BROWSER_TIMEOUT_MS}`);
  }
  if (signal?.aborted) throw new Error(`interrupted: stopped by ${signal.reason} before the browser run started`);
  const orphans = finder(table()); // a process list that cannot be read stops the run before anything starts
  const child = spawn(command, args, { cwd: REPO_ROOT, env, stdio, detached: true });
  let ended = false;
  const exit = new Promise((resolve) => {
    child.once("error", (error) => { ended = true; resolve({ error }); });
    child.once("exit", (status, by) => { ended = true; resolve({ status, by }); });
  });
  if (child.pid === undefined) throw new Error(`the browser run could not start: ${(await exit).error.message}`);
  const tree = trackTree(child.pid, table);
  child.once("exit", tree.exited);
  // A failed read is tried again at the next sample; the last look below has its own answer to one.
  const sample = () => { try { tree.sample(); } catch { /* next sample */ } };
  sample();
  let sampler = setInterval(sample, START_SAMPLE_MS);
  const slower = setTimeout(() => { clearInterval(sampler); sampler = setInterval(sample, TREE_SAMPLE_MS); }, START_PHASE_MS);
  let graceTimer;
  let exitTimer;
  let why;
  let stop;
  const stopped = new Promise((resolve) => { stop = (reason) => { why ??= reason; resolve(); }; });
  const timer = setTimeout(() => stop(`timed out after ${timeout} ms`), timeout);
  const onAbort = () => stop(`was stopped by ${signal.reason}`);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const finished = await Promise.race([exit, stopped]);
    if (!ended) {
      log(`verify:phase browser: the run ${why}; asking Playwright to clean up (up to ${grace} ms)`);
      sample();
      child.kill("SIGINT");
      await Promise.race([exit, new Promise((resolve) => { graceTimer = setTimeout(resolve, grace); })]);
    }
    const sampled = tree.recorded().length > 0;
    if (!ended) child.kill("SIGKILL"); // our own child: safe without a process list
    const killed = new Set();
    // A run that ended by itself with 0 has stopped its own web server; only another end can have lost one.
    const left = await end(tree, { ...(finished?.status === 0 ? {} : { orphans }), onKill: (pid) => killed.add(pid) });
    if (killed.size) log(`verify:phase browser: killed ${killed.size} process(es) the run left behind`);
    const { status, by } = await Promise.race([exit, new Promise((resolve) => { exitTimer = setTimeout(resolve, TREE_GONE_MS, {}); })]);
    let message;
    if (why) message = `interrupted: the browser run ${why}`;
    else if (by) message = `interrupted: the browser run was stopped by ${by}`;
    const reason = left.reason ?? (sampled ? undefined : "the run's own processes were never listed");
    const alive = survivors(left);
    if (alive || reason) {
      const what = alive || "it is not confirmed that everything it started is gone";
      throw Object.assign(new Error(`${message ?? "the browser run ended"}; and ${what}${reason ? ` (${reason})` : ""}`), { stillRunning: { ...left, reason } });
    }
    if (message) throw new Error(message);
    return status ?? 1;
  } finally {
    clearTimeout(timer);
    clearTimeout(graceTimer);
    clearTimeout(exitTimer);
    clearTimeout(slower);
    clearInterval(sampler);
    signal?.removeEventListener("abort", onAbort);
  }
}

/** Playwright's own CLI, run by this Node: no package-manager layer sits between it and the signal. */
const PLAYWRIGHT_CLI = join(REPO_ROOT, "node_modules/@playwright/test/cli.js");

/**
 * One Playwright run of admitted specs. The port must be free before it, so the app
 * under test is the one Playwright starts, and stay free after it however the run ended.
 * A rejection with `stillRunning` means the app server may be alive: keep the stack lock.
 */
export async function runPlaywright({ paths, projects, env, out, signal, timeout, supervise = superviseChild, portHeld = appPortHeld, holder = appPortHolder }) {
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
    // Without this setting a failed test leaves a copy of its page in test-results/, and that holds what was typed, the password too.
    const own = { PLAYWRIGHT_JSON_OUTPUT_NAME: file, PLAYWRIGHT_NO_COPY_PROMPT: "1" };
    code = await supervise(process.execPath, args, { env: { ...env, ...own }, signal, ...(timeout === undefined ? {} : { timeout }) });
  } catch (error) {
    failure = error;
  }
  const after = await portHeld({ settle: PORT_SETTLE_MS });
  if (after) {
    const stillRunning = mergeStillRunning(holder(), failure?.stillRunning); // the listener first: the lock carries the first pid
    throw Object.assign(new Error(`${failure ? `${failure.message}; and ` : ""}${APP.host} is still in use after the browser run (${after}). Find what holds it with: ${FIND_LISTENER}`),
      stillRunning ? { stillRunning } : {});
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

const CHECK_PORT = `check that nothing listens on ${APP.host} (${FIND_LISTENER})`;

/**
 * Keeps the lock after a run that may have left something alive, and returns what the runner
 * prints. The lock carries a pid only when it is confirmed to be the run's. The warning goes
 * into the lock's command, which every version of lock.mjs prints when it refuses.
 */
export function keepLock(release, left) {
  const clear = release.keep(left.pids[0], `ENDED, but something it started may still use the stack: ${CHECK_PORT} before you clear this lock`);
  const doubtful = [...(left.unsure ?? []).map((pid) => `-p ${pid}`), ...(left.groups ?? []).map((group) => `-g ${group}`)];
  const steps = [
    ...(left.pids.length ? [`Stop what is confirmed to be the run's with: kill -9 ${left.pids.join(" ")}.`] : []),
    ...(doubtful.length ? [`Look at what could not be identified before you stop it: ${doubtful.map((which) => (which.startsWith("-g") ? `pgrep -l ${which}` : `ps ${which}`)).join("; ")}.`] : []),
  ];
  return `verify:phase stack: the stack lock is KEPT: something the browser run started may still be using the stack: ${survivors(left) || "nothing could be named"}${left.reason ? ` (${left.reason})` : ""}. `
    + `${steps.map((step) => `${step} `).join("")}Then ${CHECK_PORT} and clear the lock with: ${clear}`;
}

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
