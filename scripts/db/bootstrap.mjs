// Guarded clean bootstrap of the local candidate database (PLAN.md Phase 0).
//
// Run through `pnpm db:bootstrap` (which wraps candidate-env.sh). Steps:
//   1. validate every migration file, then take the host-wide stack lock;
//   2. print the pre-state and refuse a database that is not empty
//      (`--recreate` first stops this project's stack and removes its volumes,
//      whatever the database looks like);
//   3. start the stack from a staged workdir whose migrations folder is empty,
//      so the CLI applies nothing (bootstrap owns the history rows it checks);
//   4. check the stack is ours, then revoke public default privileges;
//   5. apply every migration with `psql -1`, each with its history row;
//   6. print the post-state and check the history matches the files exactly.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { CANDIDATE, REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { acquireStackLock } from "./lock.mjs";
import {
  DEFAULT_ACL_QUERY, DEFAULT_PRIVILEGE_REVOKES, HISTORY_TABLE_SQL, applyAll, forwardMigrations,
} from "./migrations.mjs";
import {
  DB_CONTAINER, EXCLUDED_SERVICES, NETWORK, assertHistoryMatches, assertOwnedStack, candidateStatus, databaseState,
  ensureNetwork, formatState, inspectContainer, inspectNetwork, isEmptyState, materializeWorkdir, projectVolumes,
  pinnedQuery, psql, redact, sqlValue,
} from "./stack.mjs";

// The CLI can pull images on a cold cache; a stuck call must not hold the lock forever.
const START_TIMEOUT_MS = 20 * 60 * 1000;
const STOP_TIMEOUT_MS = 5 * 60 * 1000;

function supabase(args, label, timeout) {
  // stdout carries the local keys table: never print it. Redact what stderr echoes.
  const result = spawnSync("supabase", args, { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"], timeout, killSignal: "SIGKILL" });
  if (result.status !== 0) {
    const why = result.error ? result.error.message : (result.stderr || "").trim().slice(-1500);
    throw new Error(`${label} failed (exit ${result.status ?? result.signal}): ${redact(why)}`);
  }
}

export function parseArgs(argv) {
  const known = new Set(["--recreate"]);
  for (const arg of argv) if (!known.has(arg)) throw new Error(`REFUSING: unknown db:bootstrap argument ${arg}.`);
  return { recreate: argv.includes("--recreate") };
}

/** Reads the existing database state, but only after the stack is proven to be this project's own. */
function readOwnedState(container) {
  if (!container.State?.Running || container.State?.Paused) return { note: "its database container is not running" };
  const network = inspectNetwork();
  if (!network) return { note: `network ${NETWORK} does not exist` };
  try {
    assertOwnedStack(network.Id);
  } catch (error) {
    return { note: error.message };
  }
  return { state: databaseState() };
}

const REAL = {
  inspectContainer: () => inspectContainer(DB_CONTAINER),
  projectVolumes,
  readOwnedState,
  stop: (workdir) => supabase(["stop", "--no-backup", "--workdir", workdir], "supabase stop", STOP_TIMEOUT_MS),
  log: console.log,
};

/**
 * Prints the pre-state and decides what happens to an existing stack.
 * Plain run: only an empty, owned database (or no stack and no volumes) proceeds.
 * --recreate: always stops this project's stack and removes its volumes first,
 * whatever the database looks like (even empty, even with no container), then
 * checks nothing of it is left. No SQL runs before the ownership check.
 * `deps` is injectable so the decision table is unit-tested without Docker.
 */
export function preState(recreate, workdir, deps = REAL) {
  const { log } = deps;
  const container = deps.inspectContainer();
  if (container && container.Config?.Labels?.["com.supabase.cli.project"] !== CANDIDATE.project) {
    throw new Error(`REFUSING: ${DB_CONTAINER} exists but is not labelled as project ${CANDIDATE.project}.`);
  }
  const volumes = deps.projectVolumes();
  let empty = false;
  if (!container) {
    log(volumes.length === 0
      ? "pre-state: no database container and no volumes for this project (empty)"
      : `pre-state: no database container, but ${volumes.length} volume(s) of this project remain and may hold data`);
    empty = volumes.length === 0;
  } else {
    const { state, note } = deps.readOwnedState(container);
    if (state) {
      log(formatState("pre-state (existing database)", state));
      empty = isEmptyState(state);
    } else {
      log(`pre-state: this project's database container exists but was not read (${note})`);
    }
  }
  if (!recreate) {
    if (!empty) {
      throw new Error("REFUSING: the local candidate database is not empty or not verifiably this project's own. Rerun with --recreate to stop and remove this project's stack and build it from empty.");
    }
    return;
  }
  log(`recreate: stopping project ${CANDIDATE.project} and removing its volumes`);
  deps.stop(workdir);
  if (deps.inspectContainer()) throw new Error("REFUSING: the database container survived supabase stop.");
  const left = deps.projectVolumes();
  if (left.length > 0) throw new Error(`REFUSING: ${left.length} volume(s) of this project survived supabase stop.`);
  log("pre-state: no database container and no volumes for this project after recreate (empty)");
}

/** What this command just built always recorded its file text: a history without it is refused, with no option. */
export function checkBuiltHistory(migrations, read, log = console.log) {
  assertHistoryMatches(migrations, read, log);
}

export function main(argv = process.argv.slice(2)) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const { recreate } = parseArgs(argv);
  // Checked before the lock, any teardown or any start: a bad file name, a duplicate
  // version, a symlink or a transaction statement must not cost a database.
  const migrations = forwardMigrations(resolve(REPO_ROOT, "supabase/migrations"));
  const release = acquireStackLock({ command: "db:bootstrap", worktree: REPO_ROOT });
  const started = Date.now();
  try {
    const workdir = materializeWorkdir(process.env.HOME);
    preState(recreate, workdir);
    const networkId = ensureNetwork();
    console.log(`start: supabase start (staged workdir, empty migrations folder, network ${NETWORK})`);
    supabase(["start", "--workdir", workdir, "--network-id", NETWORK, "--exclude", EXCLUDED_SERVICES.join(",")], "supabase start", START_TIMEOUT_MS);
    candidateStatus(workdir);
    const containers = assertOwnedStack(networkId);
    console.log(`owned: ${CANDIDATE.project} API ${CANDIDATE.api}, database 127.0.0.1:58322, network ${NETWORK}`);

    const fresh = databaseState();
    console.log(formatState("fresh database", fresh));
    if (!isEmptyState(fresh)) {
      throw new Error("REFUSING: the started database is not empty; the CLI or an old volume applied something.");
    }

    console.log(`default privileges before: ${sqlValue(DEFAULT_ACL_QUERY)}`);
    psql(["-1", "-c", DEFAULT_PRIVILEGE_REVOKES]);
    console.log(`default privileges after:  ${sqlValue(DEFAULT_ACL_QUERY)}`);
    psql(["-1", "-c", HISTORY_TABLE_SQL]);

    console.log(`migrations: ${migrations.length} files, ${migrations[0].version} to ${migrations.at(-1).version}, one psql -1 transaction each`);
    applyAll(migrations, psql);

    const post = databaseState();
    console.log(formatState("post-state", post));
    checkBuiltHistory(migrations, pinnedQuery({ containers }));
    console.log(`db:bootstrap ok: ${post.historyRows} migrations recorded in ${Math.round((Date.now() - started) / 1000)}s`);
  } finally {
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
