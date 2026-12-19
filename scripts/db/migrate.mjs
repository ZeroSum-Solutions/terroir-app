// `pnpm db:migrate`: apply or revert a few additive migrations on the running local
// candidate stack, without rebuilding it (db:bootstrap builds only from empty).
//
//   pnpm db:migrate                         apply the pending migrations (at most 3)
//   pnpm db:migrate --dry-run               every check and the plan; writes nothing
//   pnpm db:migrate --revert <version>      revert the newest recorded migration
//   pnpm db:migrate --revert <version> --dry-run
//
// Under the host stack lock it makes the checks verify:phase makes (candidate status,
// the loopback network, container ownership with exact bindings, the cluster behind
// the canonical URL), and every statement goes to the database container it inspected
// (pinned by id). It refuses, before any write, a history that is not an exact prefix
// of this checkout, a pending migration without a paired down file, a symlinked down
// directory or file, a file that is not valid UTF-8, transaction control or a psql
// meta-command in a file it would run, a file that names the client encoding, and more
// than three pending migrations. Every psql it starts has PGCLIENTENCODING=UTF8: in the
// database container (docker exec -e) and the one host psql that reads the cluster id over
// the canonical URL. Each real apply or revert appends one line to
// ~/.cache/terroir-rebuild/migrate-journal.jsonl. See docs/runbooks/local-migrate.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "../local/candidate-target.mjs";
import { confirmCluster, stackReaders } from "../local/live-stack.mjs";
import { acquireStackLock } from "./lock.mjs";
import { applyArgs, clientEncodingIn, forwardMigrations, transactionControlIn, utf8Text, withoutComments } from "./migrations.mjs";
import {
  HISTORY_QUERY, PSQL_TIMEOUT_MS, assertHistoryMatches, assertOwnedStack, candidateStatus, compareHistory, pinnedPsql, pinnedQuery,
  redact, requireNetworkId,
} from "./stack.mjs";

export const MAX_PENDING = 3;
const VERSION = /^\d{4}$/;
const USAGE = "usage: pnpm db:migrate [--dry-run] | pnpm db:migrate --revert <version> [--dry-run]";

/** The four accepted forms; anything else is refused before any check runs. */
export function parseArgs(argv) {
  const args = [...argv];
  let dryRun = false;
  let revert = null;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--dry-run" && !dryRun) {
      dryRun = true;
    } else if (arg === "--revert" && revert === null) {
      const version = args.shift();
      if (version === undefined || !VERSION.test(version)) throw new Error(`REFUSING: --revert takes one four-digit version. ${USAGE}`);
      revert = version;
    } else {
      throw new Error(`REFUSING: ${arg} is not accepted. ${USAGE}`);
    }
  }
  return { mode: revert === null ? "apply" : "revert", version: revert, dryRun };
}

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const label = (migration) => `${migration.version}_${migration.name}`;

/** The recorded history (HISTORY_QUERY's JSON): an array, or a refusal. */
function recordedRows(json) {
  let rows;
  try { rows = JSON.parse(json); } catch { rows = null; }
  if (!Array.isArray(rows)) throw new Error("REFUSING: the schema_migrations answer was not a JSON array.");
  return rows;
}

/**
 * Refuses a supabase/migrations/down that is a symlink or not a directory. lstat
 * checks only the last path component, so a down file is not proof on its own: a
 * symlinked directory would make every file under it look regular. A missing
 * directory passes here; readDownFile then names the missing down file.
 */
export function assertDownDirectory(directory) {
  let stat;
  try { stat = lstatSync(resolve(directory, "down")); } catch { return; }
  if (!stat.isDirectory()) throw new Error("REFUSING: supabase/migrations/down is not a real directory (a symlink or a file); nothing was written.");
}

/**
 * The file's bytes, opened without following a symlink (O_NOFOLLOW) and without
 * waiting for a writer (O_NONBLOCK: a FIFO would otherwise block the open), and only
 * when it is a regular file. `refuse(reason)` builds the refusal; null means missing.
 */
function readRegularFile(file, refuse) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw refuse(error.code === "ELOOP" ? "is not a regular file (a symlink)" : `could not be opened (${error.code ?? error.message})`);
  }
  try {
    if (!fstatSync(fd).isFile()) throw refuse("is not a regular file (a directory, FIFO or other special file)");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * The paired down file of a migration, checked as forwardMigrations checks a forward
 * file: in a real down directory, a regular file (not a symlink), valid UTF-8, no
 * transaction control or psql meta-command (transactionControlIn), nothing that names
 * the client encoding (clientEncodingIn), no COPY ... FROM STDIN (the history delete
 * follows it on the same stdin), and at least one statement.
 */
export function readDownFile(directory, migration) {
  assertDownDirectory(directory);
  const file = resolve(directory, "down", `${label(migration)}.down.sql`);
  const bytes = readRegularFile(file, (reason) => new Error(`REFUSING: the down file of ${label(migration)} ${reason}; nothing was written.`));
  if (bytes === null) throw new Error(`REFUSING: migration ${label(migration)} has no paired down file supabase/migrations/down/${label(migration)}.down.sql.`);
  const sql = utf8Text(bytes);
  if (sql === null) throw new Error(`REFUSING: the down file of ${label(migration)} is not valid UTF-8; nothing was written.`);
  let control;
  try { control = transactionControlIn(sql); } catch (error) { throw new Error(`REFUSING: the down file of ${label(migration)} could not be scanned: ${error.message}.`); }
  if (control.length) throw new Error(`REFUSING: the down file of ${label(migration)} has a top-level transaction statement or psql meta-command (${control.join("; ")}).`);
  const encoding = clientEncodingIn(sql);
  if (encoding.length) throw new Error(`REFUSING: the down file of ${label(migration)} names or relies on the client encoding (${encoding.join("; ")}); nothing was written.`);
  const code = withoutComments(sql);
  if (/\bcopy\b[\s\S]*?\bfrom\s+stdin\b/i.test(code)) throw new Error(`REFUSING: the down file of ${label(migration)} uses COPY ... FROM STDIN.`);
  if (!code.replace(/[\s;]/g, "")) throw new Error(`REFUSING: the down file of ${label(migration)} holds no statement (an irreversible migration); it cannot be applied here.`);
  return { file, sql };
}

/**
 * The apply plan. The recorded rows must equal the first rows of the checkout exactly
 * (version, name and the recorded text; a legacy history is refused), at most
 * MAX_PENDING may be pending (checked before any down file), and every pending
 * migration needs a down file.
 */
export function planApply(migrations, historyJson, readDown) {
  const count = recordedRows(historyJson).length;
  if (count > migrations.length || compareHistory(historyJson, migrations.slice(0, count)) !== "match") {
    throw new Error("REFUSING: schema_migrations is not an exact prefix of this checkout's migrations (versions, names and recorded statements). Nothing was applied.");
  }
  const pending = migrations.slice(count);
  // Counted first: a stack this far behind is rebuilt, whatever its down files say.
  if (pending.length > MAX_PENDING) {
    throw new Error(`REFUSING: ${pending.length} migrations are pending (more than ${MAX_PENDING}); rebuild instead with pnpm db:bootstrap (docs/runbooks/local-stack.md).`);
  }
  for (const migration of pending) readDown(migration);
  return pending;
}

/**
 * The revert plan: the history equals the checkout in full (with recorded text), the
 * version is the newest recorded row, and its down file passes readDown.
 */
export function planRevert(migrations, historyJson, version, readDown) {
  if (compareHistory(historyJson, migrations) !== "match") {
    throw new Error("REFUSING: schema_migrations does not match this checkout's migrations in full (versions, names and recorded statements); nothing is reverted.");
  }
  const newest = migrations.at(-1);
  if (version !== newest.version) {
    throw new Error(`REFUSING: ${version} is not the newest recorded migration (${newest.version}); only the newest can be reverted.`);
  }
  return { migration: newest, down: readDown(newest) };
}

/** One psql -1 transaction: the down file, then the delete of its history row, then a check. */
export function revertArgs(migration, down) {
  if (!VERSION.test(migration.version)) throw new Error("REFUSING: invalid migration version.");
  const remaining = `do $terroir_migrate$ begin if exists (select 1 from supabase_migrations.schema_migrations where version >= '${migration.version}') then raise exception 'history still holds ${migration.version} or later'; end if; end $terroir_migrate$;`;
  const input = `${down.sql}\n;\ndelete from supabase_migrations.schema_migrations where version = '${migration.version}';\n${remaining}\n`;
  return { args: ["-1", "-f", "-"], input };
}

/** Opens (creating) the journal file with mode 0600 in a 0700 directory, before any write. */
export function openJournal(home) {
  if (!home || !home.startsWith("/")) throw new Error("REFUSING: HOME must be an absolute path for the migrate journal.");
  const dir = resolve(home, ".cache/terroir-rebuild");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const file = resolve(dir, "migrate-journal.jsonl");
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
  return (entry) => appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

/** The client encoding of every db:migrate session (see clientEncodingIn in migrations.mjs). */
export const CLIENT_ENCODING = "UTF8";

/**
 * stack.mjs's psql in the database container, with PGCLIENTENCODING=UTF8 set for psql
 * inside the container (docker exec -e; an environment on the docker CLI would not
 * reach it). libpq sends it as a startup parameter, which outranks a role or database
 * default, so psql scans the file as the UTF-8 the checks read.
 * @param {typeof spawnSync} spawn tests inject a recorder
 */
function encodingPinnedPsql(spawn) {
  return (args, input, container) => {
    const result = spawn("docker", ["exec", "-i", "-e", `PGCLIENTENCODING=${CLIENT_ENCODING}`, container, "psql", "-X", "-q",
      "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", ...args],
    { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: PSQL_TIMEOUT_MS, killSignal: "SIGKILL" });
    if (result.status !== 0) {
      const why = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 2000);
      throw new Error(`psql failed (exit ${result.status ?? result.signal}): ${redact(why)}`);
    }
    return result.stdout.trim();
  };
}

/** The reader and writer db:migrate uses: pinned to the inspected container, client encoding UTF8. */
export function pinnedClients(owned, spawn = spawnSync) {
  const exec = encodingPinnedPsql(spawn);
  return { exec, read: pinnedQuery(owned, exec), write: pinnedPsql(owned, exec) };
}

/**
 * The cluster id read over the canonical database URL with the host psql: the same read
 * as verify:phase's (live-stack.mjs), with PGCLIENTENCODING=UTF8 added to its environment.
 * @param {typeof spawnSync} spawn tests inject one that runs a fake psql
 */
function pinnedUrlIdentity(spawn) {
  return (dbUrl) => {
    const url = new URL(dbUrl);
    const result = spawn("psql", ["-X", "-At", "-c", "select system_identifier from pg_control_system()"], {
      encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
      env: {
        PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port, PGUSER: decodeURIComponent(url.username),
        PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.replace(/^\//, ""), PGCONNECT_TIMEOUT: "10",
        PGCLIENTENCODING: CLIENT_ENCODING,
      },
    });
    if (result.status !== 0) {
      const why = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 500);
      throw new Error(`REFUSING: the database URL could not be read to confirm its cluster: ${redact(why)}`);
    }
    return result.stdout.trim();
  };
}

/**
 * After the ownership check: the cluster check (container read and URL read), then the
 * session encoding check. Every psql these start, and every one the returned reader and
 * writer start, has PGCLIENTENCODING=UTF8.
 * @param {typeof spawnSync} spawn tests inject a recorder
 */
export function connectPinned(owned, log, spawn = spawnSync) {
  const { exec, read, write } = pinnedClients(owned, spawn);
  const readers = { ...stackReaders(owned, exec), url: pinnedUrlIdentity(spawn) };
  const systemIdentifier = confirmCluster({ log, read: readers });
  assertClientEncoding(read, log);
  return { systemIdentifier, read, write };
}

/** The session's client encoding, read through the pinned reader, must be UTF8. */
export function assertClientEncoding(read, log) {
  const encoding = read("show client_encoding");
  if (encoding !== CLIENT_ENCODING) throw new Error(`REFUSING: the db:migrate session's client encoding is ${encoding}, not ${CLIENT_ENCODING}; nothing was written.`);
  log(`db:migrate stack: client encoding ${CLIENT_ENCODING} (pinned for this session)`);
}

/** The real stack: the verify:phase checks, then readers and a writer pinned to the inspected container. */
function connectStack(log) {
  const status = candidateStatus();
  log(`db:migrate stack: candidate status ${status.API_URL} and database port ${new URL(status.DB_URL).port}`);
  const networkId = requireNetworkId();
  const containers = assertOwnedStack(networkId);
  return connectPinned({ networkId, containers }, log);
}

export const REAL = Object.freeze({
  preflight: () => { assertCleanProcessEnvironment(); assertCandidateConfig(); },
  directory: resolve(REPO_ROOT, "supabase/migrations"),
  lock: () => acquireStackLock({ command: "db:migrate", worktree: REPO_ROOT }),
  connect: connectStack,
  openJournal: () => openJournal(process.env.HOME ?? ""),
  now: () => new Date().toISOString(),
  log: console.log,
});

function apply({ migrations, stack, readDown, dryRun, deps }) {
  const { log } = deps;
  const pending = planApply(migrations, stack.read(HISTORY_QUERY), readDown);
  if (pending.length === 0) {
    log(`db:migrate: nothing to apply; schema_migrations matches all ${migrations.length} migrations of this checkout`);
    return;
  }
  log(`db:migrate plan: apply ${pending.length} migration(s) after ${migrations.length - pending.length} recorded, one psql -1 transaction each with its history row:`);
  for (const migration of pending) log(`  apply ${label(migration)} sha256 ${sha256(migration.sql)}`);
  if (dryRun) {
    log("db:migrate dry run: nothing written");
    return;
  }
  const journal = deps.openJournal();
  for (const migration of pending) {
    const { args, input } = applyArgs(migration);
    try {
      stack.write(args, input);
    } catch (error) {
      throw new Error(`migration ${label(migration)} failed (rolled back, unless the connection dropped after commit: check schema_migrations): ${error.message}`);
    }
    journal({ time: deps.now(), systemIdentifier: stack.systemIdentifier, action: "apply", version: migration.version, name: migration.name, sha256: sha256(migration.sql) });
    log(`db:migrate: applied ${label(migration)}`);
  }
  assertHistoryMatches(migrations, stack.read, log);
  log(`db:migrate ok: schema_migrations matches all ${migrations.length} migrations of this checkout`);
}

function revert({ migrations, stack, readDown, version, dryRun, deps }) {
  const { log } = deps;
  const history = stack.read(HISTORY_QUERY);
  assertHistoryMatches(migrations, () => history, log);
  const { migration, down } = planRevert(migrations, history, version, readDown);
  log(`db:migrate plan: revert ${label(migration)} in one psql -1 transaction:`);
  log(`  run supabase/migrations/down/${label(migration)}.down.sql sha256 ${sha256(down.sql)}`);
  log(`  delete from supabase_migrations.schema_migrations where version = '${migration.version}'`);
  if (dryRun) {
    log("db:migrate dry run: nothing written");
    return;
  }
  const journal = deps.openJournal();
  const { args, input } = revertArgs(migration, down);
  try {
    stack.write(args, input);
  } catch (error) {
    throw new Error(`revert of ${label(migration)} failed (rolled back, unless the connection dropped after commit: check schema_migrations): ${error.message}`);
  }
  journal({ time: deps.now(), systemIdentifier: stack.systemIdentifier, action: "revert", version: migration.version, name: migration.name, sha256: sha256(down.sql) });
  if (compareHistory(stack.read(HISTORY_QUERY), migrations.slice(0, -1)) !== "match") {
    throw new Error(`REFUSING: after the revert of ${label(migration)}, schema_migrations does not equal this checkout's migrations without it.`);
  }
  log(`db:migrate ok: reverted ${label(migration)}; schema_migrations matches the first ${migrations.length - 1} migrations of this checkout`);
}

/** @param {string[]} argv @param {typeof REAL} deps tests inject fakes */
export function main(argv = process.argv.slice(2), deps = REAL) {
  const { mode, version, dryRun } = parseArgs(argv);
  deps.preflight();
  // Checked before the lock: a bad file name, symlink, non-UTF-8 file, transaction
  // statement, psql meta-command or client encoding name, or a symlinked down
  // directory, refuses early.
  const migrations = forwardMigrations(deps.directory);
  assertDownDirectory(deps.directory);
  const readDown = (migration) => readDownFile(deps.directory, migration);
  const release = deps.lock();
  try {
    deps.log(`db:migrate: lock held by pid ${process.pid}${dryRun ? " (dry run)" : ""}`);
    const stack = deps.connect(deps.log);
    const run = mode === "apply" ? apply : revert;
    run({ migrations, stack, readDown, version, dryRun, deps });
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
