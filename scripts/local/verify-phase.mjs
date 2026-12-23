// `pnpm verify:phase <paths...> [--project=<name>] [--allow-legacy-history]`: the phase proof runner (PLAN.md Phase 0).
//
// Each path goes to its runner:
//   the e2e files in BROWSER_SPECS -> Playwright, which starts its own app server on 3140; the
//                                  run is held to run-level checks (./browser-run.mjs). Every
//                                  other e2e path is refused, and so is a mix with live files;
//   supabase/tests/**/*.sql     -> TAP through the database container's psql (rollback-only
//                                  test files; `\ir` includes are inlined);
//   src/**/*-live.test.ts       -> vitest against the bootstrapped stack, one file at a time,
//                                  live flag on, FRESH_CANDIDATE_* and a verification marker;
//   any other repo path         -> vitest (no live variables).
// Live and e2e runs get their variables only after the lock is held and the status,
// containers, history and the cluster behind the database URL are checked; the shared
// fixture refuses live variables without the marker (./live-verification.mjs).
// The flags are `--project=<name>` (Playwright projects, e2e paths only) and
// `--allow-legacy-history` (runs that use the stack: accept a history that recorded no
// migration text, and say so). Every other flag is refused: a flag can select another
// config, add retries or filter tests out.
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
import { LEGACY_HISTORY_FLAG, takeLegacyHistoryFlag } from "../db/stack.mjs";
import { admitBrowserSpec, analyzePlaywright, failOnStackChange, holdSignals, keepLock, readReport, runPlaywright } from "./browser-run.mjs";
import { CANDIDATE, REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { assertStackUnchanged, checkOwnedStack, confirmCluster, recoverLiveJournal, stackReaders, verifyLiveTarget } from "./live-stack.mjs";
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
      if (!project) throw new Error(`REFUSING: ${arg} is not accepted. The only flags are --project=<name> (e2e paths) and ${LEGACY_HISTORY_FLAG}.`);
      if (!groups.projects.includes(project[1])) groups.projects.push(project[1]);
      continue;
    }
    const path = repoRelative(arg);
    let bucket;
    if (path.startsWith("e2e/")) {
      // The raw argument, not the normalised one: `..` or `./` in an e2e path is refused.
      admitBrowserSpec(arg);
      bucket = groups.e2e;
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
    throw new Error(`usage: pnpm verify:phase <test paths...> [--project=<name>] [${LEGACY_HISTORY_FLAG}]`);
  }
  if (groups.projects.length && groups.e2e.length === 0) {
    throw new Error(`REFUSING: --project applies to Playwright, but no e2e path was given.`);
  }
  // A live suite is held to per-request checks a browser run does not make: keep the two proofs apart.
  if (groups.e2e.length && groups.live.length) {
    throw new Error("REFUSING: browser specs and live suites run separately. Give them to two verify:phase commands.");
  }
  return groups;
}

/** The classified paths, and whether the run may use a stack whose history recorded no file text. */
export function parseRun(argv) {
  const { rest, allowLegacy } = takeLegacyHistoryFlag(argv);
  const groups = classify(rest);
  if (allowLegacy && groups.e2e.length + groups.sql.length + groups.live.length === 0) {
    throw new Error(`REFUSING: ${LEGACY_HISTORY_FLAG} applies to runs that use the stack, but only unit paths were given.`);
  }
  return { groups, allowLegacy };
}

export { analyzePlaywright, assertGuardedLiveSuites };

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

/**
 * The bound on one whole runner child (a vitest or live vitest run): fifteen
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
  const report = readReport(file);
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
  const report = readReport(file);
  if (!report) return { passed: 0, failed: 1, skipped: 0, missing: [], note: `vitest wrote no report (exit ${code})` };
  return analyzeVitest(report, paths, REPO_ROOT, code, { exact: true });
}

export function verdict(results) {
  const total = { passed: 0, failed: 0, skipped: 0 };
  for (const result of results) for (const key of Object.keys(total)) total[key] += result[key];
  const missing = results.flatMap((result) => result.missing ?? []);
  const ok = results.length > 0 && missing.length === 0 && total.failed === 0 && total.skipped === 0 &&
    total.passed > 0 && results.every((result) => result.passed > 0);
  return { ok, missing, ...total };
}

/** The checks need no stack and throw at once; the run itself is asynchronous because a browser run must hear a stop signal. */
export function main(argv = process.argv.slice(2), steps = {}) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const { groups, allowLegacy } = parseRun(argv);
  assertPathsExist([...groups.e2e, ...groups.sql, ...groups.live, ...groups.unit]);
  assertGuardedLiveSuites(groups.live);
  if (groups.live.length) assertExactLiveSelection(groups.live);
  return execute(argv, groups, { allowLegacy }, steps);
}

/** The run. Its steps are parameters so that a test can prove, on a stand-in stack, which of them run and in what order. */
async function execute(argv, groups, history, {
  lock = acquireStackLock, check = checkOwnedStack, readers = stackReaders, verify = verifyLiveTarget, confirm = confirmCluster,
  unit = runVitest, sql = runSql, live = runLiveVitest, browse = runPlaywright, unchanged = assertStackUnchanged, recover = recoverLiveJournal,
}) {
  const browser = groups.e2e.length > 0;
  const needsLive = browser || groups.live.length > 0;
  const needsStack = groups.sql.length > 0 || needsLive;
  // The lock's own handlers release it and exit at once. A browser run first stops Playwright and its app server.
  const held = browser ? holdSignals() : null;
  const heard = () => new Promise((resolve) => { setImmediate(resolve); }); // a signal sent during synchronous checks arrives here
  let release = () => {};
  let stillRunning;
  let out;
  try {
    if (needsStack) release = lock({ command: `verify:phase ${argv.join(" ")}`, worktree: REPO_ROOT, signals: !browser });
    out = mkdtempSync(join(tmpdir(), "verify-phase-"));
    const results = [];
    if (groups.unit.length) results.push({ runner: "vitest", ...unit(groups.unit, out) });
    if (needsStack) {
      console.log(`verify:phase stack: lock held by pid ${process.pid}`);
      const owned = check(console.log, history);
      const { status } = owned;
      // Every statement below goes to the container just inspected (pinned by id), and
      // the cluster in it must be the one behind the canonical URL, SQL-only runs included.
      const read = readers(owned);
      const target = needsLive ? verify(owned, { read }) : undefined;
      const systemIdentifier = target?.systemIdentifier ?? confirm({ read });
      const marker = target?.marker;
      try {
        if (groups.sql.length) results.push({ runner: "sql", ...sql(groups.sql, { systemIdentifier, run: read.sql }) });
        if (groups.live.length) results.push({ runner: "vitest-live", ...live(groups.live, status, marker, out) });
        if (browser) {
          await heard();
          try {
            results.push({ runner: "playwright", ...await browse({
              paths: groups.e2e, projects: groups.projects, env: e2eEnvironment(status, process.env, marker), out, signal: held.signal,
            }) });
          } catch (error) {
            stillRunning = error.stillRunning; // read here: a later step may throw over this error
            throw error;
          }
        }
      } finally {
        if (browser) failOnStackChange(results.find((result) => result.runner === "playwright"), () => unchanged(owned, systemIdentifier, { read }));
        // A suite restores what it switched; a killed worker cannot. Put back what its
        // journal recorded on this cluster before the lock is released.
        if (target) recover({ home: process.env.HOME ?? "", systemIdentifier, run: read.replay, when: "after the run" });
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
    if (held) await heard();
    if (held?.signal.aborted) throw new Error(`interrupted: stopped by ${held.signal.reason} after the tests finished (${line})`);
    console.log(`verify:phase ok ${line}`);
  } catch (error) {
    if (held) await heard(); // whatever failed, a signal sent meanwhile decides the exit code
    if (held?.signal.aborted) process.exitCode = held.exitCode();
    throw error;
  } finally {
    try {
      if (out) rmSync(out, { recursive: true, force: true });
    } finally {
      if (stillRunning) console.error(keepLock(release, stillRunning));
      else release();
      held?.release();
    }
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode ||= 1;
  }
}
