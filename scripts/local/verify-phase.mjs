// `pnpm verify:phase <paths...> [--project=<name>]`: the phase proof runner (PLAN.md Phase 0).
//
// Each path goes to its runner:
//   e2e/**/*.test.ts            -> refused: e2e runs are withheld from the stack, because the
//                                  app server and browser bypass the per-request checks;
//   supabase/tests/**/*.sql     -> TAP through the database container's psql (rollback-only
//                                  test files; `\ir` includes are inlined);
//   src/**/*-live.test.ts       -> vitest against the bootstrapped stack, one file at a time,
//                                  live flag on, FRESH_CANDIDATE_* and a verification marker;
//   any other repo path         -> vitest (no live variables).
// Live and e2e runs get their variables only after the lock is held and the status,
// containers, history and the cluster behind the database URL are checked; the shared
// fixture refuses live variables without the marker (./live-verification.mjs).
// The only flag is `--project=<name>` (Playwright projects, e2e paths only). Every other
// flag is refused: a flag can select another config, add retries or filter tests out.
//
// It prints `verify:phase ok passed N skipped 0 failed 0` only when every runner
// passes, nothing fails or skips, and EVERY requested path and project ran at least
// one test: a missing path, a path that matched no test and a zero-test SQL file all
// fail, even when other paths pass. A Playwright flaky test (passed only on a retry)
// counts as a failure. SQL and e2e runs also require the database history to match
// this checkout's migrations.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { acquireStackLock } from "../db/lock.mjs";
import { CANDIDATE, REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { checkOwnedStack, confirmCluster, recoverLiveJournal, stackReaders, verifyLiveTarget } from "./live-stack.mjs";
import { assertGuardedLiveSuites } from "./live-suite-admission.mjs";
import { LIVE_WORKER_FLAGS, assertExactLiveSelection } from "./live-selection.mjs";
import { VERIFICATION_VARIABLE, clusterGuardSql } from "./live-verification.mjs";

const SQL_ROOT = "supabase/tests";
const MAX_INCLUDE_DEPTH = 4;

/** A repo-relative POSIX path without `..`, or a refusal. */
function repoRelative(arg) {
  if (arg.includes("\0") || arg.startsWith("/") || /^[a-zA-Z]:/.test(arg)) {
    throw new Error(`REFUSING: ${arg} is not a repo-relative path.`);
  }
  const normal = posix.normalize(arg).replace(/\/$/, "");
  if (normal === ".." || normal.startsWith("../") || normal === "." || normal === "") {
    throw new Error(`REFUSING: ${arg} leaves the repository.`);
  }
  return normal;
}

export function classify(argv) {
  const groups = { e2e: [], sql: [], live: [], unit: [], projects: [] };
  for (const arg of argv) {
    if (arg.startsWith("-")) {
      const project = /^--project=([a-z0-9][a-z0-9_-]*)$/i.exec(arg);
      if (!project) throw new Error(`REFUSING: ${arg} is not accepted. The only flag is --project=<name> (e2e paths).`);
      if (!groups.projects.includes(project[1])) groups.projects.push(project[1]);
      continue;
    }
    const path = repoRelative(arg);
    let bucket;
    if (path.startsWith("e2e/")) {
      if (!/^e2e\/.+\.test\.ts$/.test(path)) throw new Error(`REFUSING: ${path} is not an e2e/**/*.test.ts file.`);
      // Withheld: the app server and the browser an e2e run starts send their requests
      // straight to the stack, past the fixture's per-request checks, and the dev server
      // drops the verification variables. Until they share the verified transport, no
      // e2e run is bound to the stack.
      throw new Error(`REFUSING: ${path} is an e2e file. E2e runs are withheld from the stack: the app server and the browser do not pass through the per-request verification (docs/runbooks/local-stack.md).`);
    } else if (path.endsWith(".sql")) {
      if (!path.startsWith(`${SQL_ROOT}/`)) throw new Error(`REFUSING: SQL test files must be under ${SQL_ROOT}/; ${path} is not.`);
      // Down assertions expect a database AFTER a down migration; fixtures are includes, not tests;
      // *-concurrency scripts are multi-session helpers with no TAP plan.
      if (/_down_assertions\.sql$/.test(path) || /\/fixtures\//.test(path) || /-concurrency\//.test(path)) {
        throw new Error(`REFUSING: ${path} is a down-assertion, fixture or concurrency script, not a bootstrapped-database test.`);
      }
      bucket = groups.sql;
    } else if (/^src\/.+-live\.test\.ts$/.test(path)) {
      bucket = groups.live;
    } else {
      bucket = groups.unit;
    }
    if (!bucket.includes(path)) bucket.push(path);
  }
  if (groups.e2e.length + groups.sql.length + groups.live.length + groups.unit.length === 0) {
    throw new Error("usage: pnpm verify:phase <test paths...> [--project=<name>]");
  }
  if (groups.projects.length && groups.e2e.length === 0) {
    throw new Error(`REFUSING: --project applies to Playwright, but no e2e path was given.`);
  }
  return groups;
}

export { assertGuardedLiveSuites };

/** Every requested path must be an existing file inside the repository (symlinks resolved). */
export function assertPathsExist(paths, root = REPO_ROOT) {
  const realRoot = realpathSync(root);
  for (const path of paths) {
    const full = resolve(root, path);
    if (!existsSync(full)) throw new Error(`REFUSING: ${path} does not exist.`);
    const real = realpathSync(full);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error(`REFUSING: ${path} resolves outside the repository.`);
    // Vitest reads a positional argument as a substring filter: a directory or a
    // partial name would select every file that contains it.
    if (!statSync(real).isFile()) throw new Error(`REFUSING: ${path} is not a file. Name each test file.`);
  }
}

/**
 * Counts from a TAP stream. Only unindented, numbered `ok` / `not ok` lines count.
 * Exactly one plan is required and it must be above zero and equal the number of
 * results; a `Bail out!` line fails the run.
 */
export function parseTap(text) {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const plans = lines.map((line) => /^1\.\.(\d+)$/.exec(line)).filter(Boolean);
  let passed = 0, failed = 0, skipped = 0;
  for (const line of lines) {
    const match = /^(not ok|ok) \d+\b(.*)$/.exec(line);
    if (!match) continue;
    if (/#\s*(skip|todo)\b/i.test(match[2])) skipped += 1;
    else if (match[1] === "ok") passed += 1;
    else failed += 1;
  }
  const total = passed + failed + skipped;
  if (plans.length !== 1 || Number(plans[0][1]) === 0 || Number(plans[0][1]) !== total) failed += 1;
  if (lines.some((line) => /^Bail out!/i.test(line))) failed += 1;
  return { passed, failed, skipped };
}

const inside = (rel, path) => rel === path || rel.startsWith(`${path.replace(/\/$/, "")}/`);

/**
 * Vitest JSON report -> counts, with the paths that ran no passing test. With
 * `exact`, a file in the report that is not one of `paths` fails the run.
 */
export function analyzeVitest(report, paths, root = REPO_ROOT, exitStatus = 0, { exact = false } = {}) {
  let passed = 0, failed = 0, skipped = 0;
  const perPath = new Map(paths.map((path) => [path, 0]));
  const unexpected = [];
  for (const file of report.testResults ?? []) {
    const rel = relative(root, file.name).split(sep).join("/");
    if (exact && !paths.includes(rel)) unexpected.push(rel);
    let filePassed = 0;
    let fileFailed = 0;
    for (const test of file.assertionResults ?? []) {
      if (test.status === "passed") filePassed += 1;
      else if (test.status === "failed") fileFailed += 1;
      else skipped += 1;
    }
    if (file.status === "failed" && fileFailed === 0) fileFailed = 1; // a suite that failed to load
    passed += filePassed;
    failed += fileFailed;
    for (const path of paths) if (inside(rel, path)) perPath.set(path, perPath.get(path) + filePassed);
  }
  skipped = Math.max(skipped, (report.numPendingTests ?? 0) + (report.numTodoTests ?? 0));
  if (exitStatus !== 0 && failed === 0) failed = 1;
  failed += unexpected.length;
  const missing = [...perPath].filter(([, n]) => n === 0).map(([path]) => path);
  return { passed, failed, skipped, missing, ...(unexpected.length ? { note: `ran files that were not admitted: ${unexpected.join(", ")}` } : {}) };
}

/** Playwright JSON report -> counts. Flaky and expected-failure tests are failures. */
export function analyzePlaywright(report, paths, projects = [], exitStatus = 0) {
  let passed = 0, failed = 0, skipped = 0;
  const perPath = new Map(paths.map((path) => [path, 0]));
  const perProject = new Map(projects.map((project) => [project, 0]));
  const walk = (suite) => {
    for (const spec of suite.specs ?? []) {
      const file = `e2e/${String(spec.file ?? suite.file ?? "").replace(/^\.?\//, "")}`;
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
  failed += (report.errors ?? []).length;
  if (exitStatus !== 0 && failed === 0) failed = 1;
  const missing = [...perPath, ...[...perProject].map(([project, n]) => [`--project=${project}`, n])]
    .filter(([, n]) => n === 0).map(([name]) => name);
  return { passed, failed, skipped, missing };
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The bound on one whole runner child (a vitest, live vitest or Playwright run): fifteen
 * minutes, the child guard's ceiling. Six live suites (27 tests) took 45 s on the local stack.
 */
export const RUN_TIMEOUT_MS = 15 * 60 * 1000;

export function run(cmd, args, env, timeout = RUN_TIMEOUT_MS) {
  // An importer sets both: Node reads an object list as the options, so refuse it, and any timeout past the ceiling.
  if (!Array.isArray(args)) throw new Error(`run() refuses ${cmd} arguments that are not an array`);
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > RUN_TIMEOUT_MS) {
    throw new Error(`run() refuses timeout ${String(timeout)}: a run needs a whole number of ms from 1 to ${RUN_TIMEOUT_MS}`);
  }
  const result = spawnSync(cmd, args, { cwd: REPO_ROOT, env, stdio: "inherit", timeout, killSignal: "SIGKILL" });
  if (result.error?.code === "ETIMEDOUT") throw new Error(`interrupted: ${cmd} timed out after ${timeout} ms and was killed`);
  if (result.signal) throw new Error(`interrupted: ${cmd} was stopped by ${result.signal}`);
  return result.status ?? 1;
}

function runVitest(paths, out) {
  const file = join(out, "vitest.json");
  const status = run("pnpm", ["exec", "vitest", "run", ...paths, "--reporter=default", "--reporter=json", `--outputFile.json=${file}`], process.env);
  const report = readJson(file);
  if (!report) return { passed: 0, failed: 1, skipped: 0, missing: [], note: `vitest wrote no report (exit ${status})` };
  return analyzeVitest(report, paths, REPO_ROOT, status);
}

/** Replaces `\ir <file>` lines with the file's text; includes stay inside supabase/tests. */
export function inlineIncludes(path, root = REPO_ROOT, depth = 0) {
  if (depth > MAX_INCLUDE_DEPTH) throw new Error(`REFUSING: ${path} includes files more than ${MAX_INCLUDE_DEPTH} deep.`);
  const base = resolve(root, SQL_ROOT);
  const full = resolve(root, path);
  if (!full.startsWith(base + sep)) throw new Error(`REFUSING: ${path} is outside ${SQL_ROOT}/.`);
  return readFileSync(full, "utf8").split("\n").map((line) => {
    const include = /^\\ir\s+(\S+)\s*$/.exec(line);
    if (!include) return line;
    return inlineIncludes(relative(root, resolve(dirname(full), include[1])), root, depth + 1);
  }).join("\n");
}

// The test files call pgTAP (plan, ok, is, ...) but do not create it. The extension
// lives in `extensions`, outside public, so it does not touch the schema the types
// and migration history describe. The files themselves begin and roll back.
export const PGTAP_PRELUDE = "create extension if not exists pgtap with schema extensions;\nset search_path = public, extensions;\n";

/**
 * One SQL suite as the runner sends it: the check of the verified cluster first, then
 * the pgTAP prelude, then the file. A session on any other cluster stops at the check.
 */
export function sqlSuiteScript(path, systemIdentifier, root = REPO_ROOT) {
  return `${clusterGuardSql(systemIdentifier)}\n${PGTAP_PRELUDE}${inlineIncludes(path, root)}`;
}

function runSql(paths, { systemIdentifier, run }) {
  const totals = { passed: 0, failed: 0, skipped: 0, missing: [] };
  for (const path of paths) {
    let counts;
    try {
      counts = parseTap(run(sqlSuiteScript(path, systemIdentifier)));
    } catch (error) {
      console.error(`${path}: ${error.message}`);
      counts = { passed: 0, failed: 1, skipped: 0 };
    }
    console.log(`${path}: passed ${counts.passed} skipped ${counts.skipped} failed ${counts.failed}`);
    for (const key of ["passed", "failed", "skipped"]) totals[key] += counts[key];
    if (counts.passed === 0) totals.missing.push(path);
  }
  return totals;
}

const LIVE_KEY = /^(FRESH_CANDIDATE_|RUN_PILOT_FRESH_LIVE_TESTS$|TERROIR_LIVE_VERIFICATION$)/;

/**
 * The environment a live suite gets. The URLs are always the canonical 127.0.0.1
 * candidate endpoints the runner verified, never whatever form the status printed.
 */
export function e2eEnvironment(status, base = process.env, marker) {
  const db = new URL(CANDIDATE.db);
  const inherited = Object.fromEntries(Object.entries(base).filter(([key]) => !LIVE_KEY.test(key)));
  return {
    ...inherited,
    ...(marker ? { [VERIFICATION_VARIABLE]: marker } : {}),
    RUN_PILOT_FRESH_LIVE_TESTS: "1",
    FAIL_ON_SKIPPED_TESTS: "1",
    NEXT_PUBLIC_SUPABASE_URL: CANDIDATE.api,
    FRESH_CANDIDATE_API_URL: CANDIDATE.api,
    FRESH_CANDIDATE_DB_URL: CANDIDATE.db,
    FRESH_CANDIDATE_DB_OWNER_ROLE: decodeURIComponent(db.username),
    FRESH_CANDIDATE_DB_NAME: db.pathname.replace(/^\//, ""),
    FRESH_CANDIDATE_PUBLISHABLE_KEY: status.PUBLISHABLE_KEY,
    FRESH_CANDIDATE_SERVICE_ROLE_KEY: status.SERVICE_ROLE_KEY,
  };
}

/** The live run: one file at a time, workers that cannot build code from strings. */
export function liveVitestArgs(paths, file) {
  return ["exec", "vitest", "run", ...paths, "--maxWorkers=1", "--no-file-parallelism", ...LIVE_WORKER_FLAGS.map((flag) => `--execArgv=${flag}`),
    "--reporter=default", "--reporter=json", `--outputFile.json=${file}`];
}

function runLiveVitest(paths, status, marker, out) {
  const file = join(out, "vitest-live.json");
  const code = run("pnpm", liveVitestArgs(paths, file), e2eEnvironment(status, process.env, marker));
  const report = readJson(file);
  if (!report) return { passed: 0, failed: 1, skipped: 0, missing: [], note: `vitest wrote no report (exit ${code})` };
  return analyzeVitest(report, paths, REPO_ROOT, code, { exact: true });
}

function runPlaywright(paths, projects, status, marker, out) {
  const file = join(out, "playwright.json");
  const env = { ...e2eEnvironment(status, process.env, marker), PLAYWRIGHT_JSON_OUTPUT_NAME: file };
  const code = run("pnpm", ["exec", "playwright", "test", ...paths, ...projects.map((project) => `--project=${project}`),
    "--reporter=list,json,./e2e/no-skips-reporter.ts"], env);
  const report = readJson(file);
  if (!report) return { passed: 0, failed: 1, skipped: 0, missing: [], note: `playwright wrote no report (exit ${code})` };
  return analyzePlaywright(report, paths, projects, code);
}

export function verdict(results) {
  const total = { passed: 0, failed: 0, skipped: 0 };
  for (const result of results) for (const key of Object.keys(total)) total[key] += result[key];
  const missing = results.flatMap((result) => result.missing ?? []);
  const ok = results.length > 0 && missing.length === 0 && total.failed === 0 && total.skipped === 0 &&
    total.passed > 0 && results.every((result) => result.passed > 0);
  return { ok, missing, ...total };
}

export function main(argv = process.argv.slice(2)) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const groups = classify(argv);
  assertPathsExist([...groups.e2e, ...groups.sql, ...groups.live, ...groups.unit]);
  assertGuardedLiveSuites(groups.live);
  if (groups.live.length) assertExactLiveSelection(groups.live);
  const needsLive = groups.e2e.length > 0 || groups.live.length > 0;
  const needsStack = groups.sql.length > 0 || needsLive;
  const release = needsStack ? acquireStackLock({ command: `verify:phase ${argv.join(" ")}`, worktree: REPO_ROOT }) : () => {};
  let out;
  try {
    out = mkdtempSync(join(tmpdir(), "verify-phase-"));
    const results = [];
    if (groups.unit.length) results.push({ runner: "vitest", ...runVitest(groups.unit, out) });
    if (needsStack) {
      console.log(`verify:phase stack: lock held by pid ${process.pid}`);
      const owned = checkOwnedStack();
      const { status } = owned;
      // Every statement below goes to the container just inspected (pinned by id), and
      // the cluster in it must be the one behind the canonical URL, SQL-only runs included.
      const read = stackReaders(owned);
      const live = needsLive ? verifyLiveTarget(owned, { read }) : undefined;
      const systemIdentifier = live?.systemIdentifier ?? confirmCluster({ read });
      const marker = live?.marker;
      try {
        if (groups.sql.length) results.push({ runner: "sql", ...runSql(groups.sql, { systemIdentifier, run: read.sql }) });
        if (groups.live.length) results.push({ runner: "vitest-live", ...runLiveVitest(groups.live, status, marker, out) });
        if (groups.e2e.length) results.push({ runner: "playwright", ...runPlaywright(groups.e2e, groups.projects, status, marker, out) });
      } finally {
        // A suite restores what it switched; a killed worker cannot. Put back what its
        // journal recorded on this cluster before the lock is released.
        if (live) {
          recoverLiveJournal({ home: process.env.HOME ?? "", systemIdentifier: live.systemIdentifier, run: read.replay, when: "after the run" });
        }
      }
    }
    for (const result of results) {
      console.log(`verify:phase ${result.runner}: passed ${result.passed} skipped ${result.skipped} failed ${result.failed}${result.note ? ` (${result.note})` : ""}`);
    }
    const total = verdict(results);
    const line = `passed ${total.passed} skipped ${total.skipped} failed ${total.failed}`;
    if (!total.ok) {
      const ran = total.missing.length ? `; no passing test for: ${total.missing.join(", ")}` : "";
      throw new Error(`verify:phase FAILED ${line}${ran} (every path and runner must pass at least one test, with no skips)`);
    }
    console.log(`verify:phase ok ${line}`);
  } finally {
    if (out) rmSync(out, { recursive: true, force: true });
    release();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
