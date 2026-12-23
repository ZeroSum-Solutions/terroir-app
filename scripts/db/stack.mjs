// Shared helpers for the one local candidate stack: identity checks, status and
// SQL through the database container's own psql (PG17; the host psql may be
// older). No helper prints a key or a connection secret.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import { CANDIDATE, REPO_ROOT, assertCandidateApiUrl, assertCandidateDbUrl } from "../local/candidate-target.mjs";

// A hung statement must not hold the stack lock forever.
export const PSQL_TIMEOUT_MS = 10 * 60 * 1000;
// A Docker object query or the network create answers in about a second; a stalled
// daemon must not pin the caller. SIGKILL, because a child can catch SIGTERM.
export const DOCKER_QUERY_TIMEOUT_MS = 30 * 1000;
// `supabase status` asks Docker about every service container, so it gets more room.
export const SUPABASE_STATUS_TIMEOUT_MS = 60 * 1000;
export const NETWORK = "terroir-rebuild-local-loopback";
export const DB_CONTAINER = `supabase_db_${CANDIDATE.project}`;
// Services the bootstrap and the receiving proof do not use. Storage, Auth,
// REST, Kong, Realtime and the mailbox stay on.
export const EXCLUDED_SERVICES = ["studio", "edge-runtime", "imgproxy", "vector", "logflare", "supavisor", "postgres-meta"];

/** Staged Supabase workdir: the exact config, the email templates it names and an empty migrations folder. */
export function workdirFor(home) {
  return resolve(home, ".cache/terroir-rebuild/bootstrap-workdir");
}

export function materializeWorkdir(home) {
  const workdir = workdirFor(home);
  rmSync(workdir, { recursive: true, force: true });
  mkdirSync(resolve(workdir, "supabase/migrations"), { recursive: true, mode: 0o700 });
  const source = resolve(REPO_ROOT, "supabase/config.toml");
  const target = resolve(workdir, "supabase/config.toml");
  copyFileSync(source, target);
  if (!readFileSync(source).equals(readFileSync(target))) {
    throw new Error("REFUSING: the staged config.toml differs from supabase/config.toml.");
  }
  // The CLI refuses the whole config when a template that it names is missing.
  cpSync(resolve(REPO_ROOT, "supabase/templates"), resolve(workdir, "supabase/templates"), { recursive: true });
  return workdir;
}

function readJson(command, args) {
  try {
    return JSON.parse(execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
      timeout: SUPABASE_STATUS_TIMEOUT_MS, killSignal: "SIGKILL" }));
  } catch {
    return null;
  }
}

/** Docker's "does not exist" answer: older daemons say "No such …", Docker 29 says "network <name> not found". */
export function isMissingObject(stderr) {
  return /no such (object|container|network|volume)|^Error response from daemon: (network|container|object) \S+ not found\s*$/im.test(stderr);
}

/** Runs `docker inspect`: null only when Docker says the object does not exist; any other failure throws. */
function dockerInspect(kind, name) {
  try {
    return JSON.parse(execFileSync("docker", [kind, "inspect", name],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: DOCKER_QUERY_TIMEOUT_MS, killSignal: "SIGKILL" }))?.[0] ?? null;
  } catch (error) {
    if (isMissingObject(String(error.stderr ?? ""))) return null;
    throw new Error(`REFUSING: docker ${kind} inspect ${name} failed, so its state is unknown: ${redact(String(error.stderr ?? error.message)).trim().slice(0, 300)}`);
  }
}

/** Removes anything that looks like a key or token from text that may be printed. */
export function redact(text) {
  return text.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+|sb_(?:secret|publishable)_\S+|postgres(?:ql)?:\/\/\S+/g, "[redacted]");
}

/** @returns {null | Record<string, any>} */
export function inspectContainer(name) {
  return dockerInspect("container", name);
}

/**
 * The ownership checks' read of Docker: a container by default, or with kind
 * "volume" the generic read-only `docker inspect --type volume` (never a volume
 * subcommand). Null only when Docker says the object does not exist.
 * @returns {null | Record<string, any>}
 */
export function inspectStackObject(name, kind = "container") {
  if (kind !== "volume") return inspectContainer(name);
  try {
    return JSON.parse(execFileSync("docker", ["inspect", "--type", "volume", name],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: DOCKER_QUERY_TIMEOUT_MS, killSignal: "SIGKILL" }))?.[0] ?? null;
  } catch (error) {
    if (isMissingObject(String(error.stderr ?? ""))) return null;
    throw new Error(`REFUSING: docker inspect --type volume ${name} failed, so its state is unknown: ${redact(String(error.stderr ?? error.message)).trim().slice(0, 300)}`);
  }
}

/** The candidate network, validated, or null when it does not exist. Never creates it. */
export function inspectNetwork() {
  const network = dockerInspect("network", NETWORK);
  if (network) assertLoopbackBridge(network);
  return network;
}

function assertLoopbackBridge(network) {
  if (typeof network?.Id !== "string" || network.Driver !== "bridge" ||
      network.Options?.["com.docker.network.bridge.host_binding_ipv4"] !== "127.0.0.1") {
    throw new Error(`REFUSING: network ${NETWORK} is not a loopback-only bridge.`);
  }
}

/** Read-only callers: the network id of the existing candidate network; it is never created here. */
export function requireNetworkId() {
  const network = inspectNetwork();
  if (!network) throw new Error(`REFUSING: network ${NETWORK} does not exist; run pnpm db:bootstrap first.`);
  return network.Id;
}

/** Docker volumes the Supabase CLI labelled for this project (they outlive a plain `supabase stop`). */
export function projectVolumes() {
  return listLines("docker", ["volume", "ls", "-q", "--filter", `label=com.supabase.cli.project=${CANDIDATE.project}`]);
}

function listLines(command, args) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
    timeout: DOCKER_QUERY_TIMEOUT_MS, killSignal: "SIGKILL" })
    .split("\n").map((line) => line.trim()).filter(Boolean);
}

/** Bootstrap only: creates the loopback network when it is absent. */
export function ensureNetwork() {
  let network = inspectNetwork();
  if (!network) {
    execFileSync("docker", ["network", "create", "--driver", "bridge",
      "--opt", "com.docker.network.bridge.host_binding_ipv4=127.0.0.1",
      "--label", `com.supabase.cli.project=${CANDIDATE.project}`, NETWORK],
    { stdio: "ignore", timeout: DOCKER_QUERY_TIMEOUT_MS, killSignal: "SIGKILL" });
    console.log(`network: created ${NETWORK} (loopback-only bindings)`);
    network = dockerInspect("network", NETWORK);
  }
  assertLoopbackBridge(network);
  return network.Id;
}

/** Status JSON from the CLI; checked against the exact candidate endpoints. */
export function candidateStatus(workdir) {
  const args = ["status", "-o", "json", ...(workdir ? ["--workdir", workdir] : [])];
  const status = readJson("supabase", args);
  if (!status || typeof status !== "object") throw new Error("Candidate status unavailable or malformed; output redacted.");
  assertCandidateApiUrl(status.API_URL);
  assertCandidateDbUrl(status.DB_URL);
  for (const key of ["PUBLISHABLE_KEY", "SERVICE_ROLE_KEY"]) {
    if (typeof status[key] !== "string" || !status[key]) throw new Error(`Candidate status missing ${key}.`);
  }
  return status;
}

/** Where Postgres keeps its cluster inside the database container (its data_directory). */
export const DATA_DIRECTORY = "/var/lib/postgresql/data";
/** The project's own database volume, created by the CLI for this project and no other. */
export const DB_VOLUME = `supabase_db_${CANDIDATE.project}`;

/**
 * The two endpoints the candidate exposes: container, container port and the one host
 * binding it must have. The database endpoint also names the one volume that must hold
 * its data directory.
 */
export const OWNED_ENDPOINTS = Object.freeze([
  Object.freeze({ name: DB_CONTAINER, port: "5432/tcp", host: "127.0.0.1", hostPort: "58322", volume: DB_VOLUME }),
  Object.freeze({ name: CANDIDATE.kong, port: "8000/tcp", host: "127.0.0.1", hostPort: "58321", volume: null }),
]);

/**
 * The storage behind the data directory: exactly one mount there, a named Docker volume
 * (not a bind of some host directory) with the project's database volume name. That
 * volume must itself be the one the Supabase CLI made for this project: its project
 * label, the local driver, and no driver options at all (a local volume with
 * `device`, `o=bind` or `type` options mounts some other directory or device). Read
 * with the read-only inspect only; option values are never printed.
 */
function dataVolumeOf(container, expected, inspect) {
  const mounts = Array.isArray(container?.Mounts) ? container.Mounts : [];
  const data = mounts.filter((mount) => mount?.Destination === DATA_DIRECTORY);
  if (data.length !== 1 || data[0].Type !== "volume" || data[0].Name !== expected) {
    throw new Error(`REFUSING: ${DB_CONTAINER} does not keep ${DATA_DIRECTORY} on the project's volume ${expected} (found ${
      data.map((mount) => `${mount?.Type}:${mount?.Name ?? mount?.Source}`).join(", ") || "no mount"}).`);
  }
  const volume = inspect(expected, "volume");
  const options = volume?.Options ?? null;
  const optionKeys = options === null ? [] : typeof options === "object" && !Array.isArray(options) ? Object.keys(options) : ["(not an object)"];
  const label = volume?.Labels?.["com.supabase.cli.project"];
  if (volume?.Name !== expected || label !== CANDIDATE.project || volume?.Driver !== "local" || optionKeys.length !== 0) {
    throw new Error(`REFUSING: volume ${expected} is not the local volume the Supabase CLI made for ${CANDIDATE.project} (${
      volume ? `label ${label ?? "none"}, driver ${volume.Driver ?? "none"}, options [${optionKeys.join(", ")}]` : "no such volume"}).`);
  }
  return data[0].Name;
}

/**
 * The running API and database containers belong to this project and network, and
 * each publishes exactly one port binding: the canonical IPv4 loopback address and
 * the configured port. An IPv6, wildcard or extra binding is refused, because the
 * suites connect to 127.0.0.1 and another listener could answer elsewhere. The
 * database container must keep its data directory on the project's own volume.
 * `inspect(name, kind)` reads a container, or the data volume with kind "volume".
 * Returns the identity (container id, start time, and the database volume) of each endpoint.
 */
export function assertOwnedStack(networkId, inspect = inspectStackObject) {
  const identity = {};
  for (const { name, port, host, hostPort, volume } of OWNED_ENDPOINTS) {
    const container = inspect(name);
    const all = Object.values(container?.NetworkSettings?.Ports ?? {}).flatMap((value) => value ?? []);
    const only = all.length === 1 ? all[0] : null;
    if (container?.Config?.Labels?.["com.supabase.cli.project"] !== CANDIDATE.project ||
        !container?.State?.Running || container?.State?.Paused ||
        container?.NetworkSettings?.Networks?.[NETWORK]?.NetworkID !== networkId ||
        container?.NetworkSettings?.Ports?.[port]?.length !== 1 ||
        only?.HostIp !== host || only?.HostPort !== hostPort ||
        typeof container?.Id !== "string" || !container.Id ||
        typeof container?.State?.StartedAt !== "string" || !container.State.StartedAt) {
      throw new Error(`REFUSING: ${name} is not this project's container on ${NETWORK} with the one binding ${host}:${hostPort}.`);
    }
    identity[name] = { id: container.Id, startedAt: container.State.StartedAt, ...(volume ? { volume: dataVolumeOf(container, volume, inspect) } : {}) };
  }
  return identity;
}

/**
 * Runs SQL in the database container (by name, or by the id an ownership check
 * returned). Returns trimmed stdout; throws with stderr on failure.
 */
export function psql(args, input, container = DB_CONTAINER) {
  const result = spawnSync("docker", ["exec", "-i", container, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
    "-U", "postgres", "-d", "postgres", ...args],
  { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: PSQL_TIMEOUT_MS, killSignal: "SIGKILL" });
  if (result.status !== 0) {
    const why = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 2000);
    const error = new Error(`psql failed (exit ${result.status ?? result.signal}): ${redact(why)}`);
    error.stdout = result.stdout;
    throw error;
  }
  return result.stdout.trim();
}

const CONTAINER_ID = /^[0-9a-f]{64}$/;

/**
 * psql pinned to the database container `assertOwnedStack` inspected: `docker exec`
 * by its full id, so a container recreated under the same name since the check is
 * not reached.
 * @param {{ containers: Record<string, { id: string }> }} owned
 * @param {(args: string[], input: string | undefined, container: string) => string} [exec] tests inject a recorder
 */
export function pinnedPsql(owned, exec = psql) {
  const id = owned?.containers?.[DB_CONTAINER]?.id;
  if (typeof id !== "string" || !CONTAINER_ID.test(id)) {
    throw new Error("REFUSING: the inspected database container has no full container id to pin psql to.");
  }
  return (args, input) => exec(args, input, id);
}

export function sqlValue(query) {
  return psql(["-At", "-c", query]);
}

/**
 * Pre/post state of the database as plain counts. "Empty" means exactly: no
 * supabase_migrations.schema_migrations table, no relation or function in
 * public, no row in auth.users and no object in storage.objects. Anything else
 * (extra schemas, roles, grants) is not inspected.
 */
const STATE_QUERY = `select
  (to_regclass('supabase_migrations.schema_migrations') is not null)::text || '|' ||
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public') || '|' ||
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public') || '|' ||
  (select count(*) from auth.users) || '|' ||
  (select count(*) from storage.objects)`;

/** Parses the state query answer strictly: anything but the exact shape throws. */
export function parseState(text, historyRows) {
  const match = /^(true|false)\|(\d+)\|(\d+)\|(\d+)\|(\d+)$/.exec(String(text).trim());
  if (!match) throw new Error(`REFUSING: the database state answer was not the expected shape (${JSON.stringify(String(text).slice(0, 80))}).`);
  const [, history, relations, functions, users, objects] = match;
  return {
    historyTable: history === "true", historyRows,
    publicRelations: Number(relations), publicFunctions: Number(functions), authUsers: Number(users), storageObjects: Number(objects),
  };
}

export function isEmptyState(state) {
  return !state.historyTable && state.publicRelations === 0 && state.publicFunctions === 0 &&
    state.authUsers === 0 && state.storageObjects === 0;
}

export function databaseState() {
  const state = parseState(sqlValue(STATE_QUERY), 0);
  if (!state.historyTable) return state;
  const rows = sqlValue("select count(*) from supabase_migrations.schema_migrations");
  if (!/^\d+$/.test(rows)) throw new Error("REFUSING: the schema_migrations row count was not a number.");
  return { ...state, historyRows: Number(rows) };
}

export function formatState(label, state) {
  return `${label}: schema_migrations ${state.historyTable ? "present" : "absent"}, rows ${state.historyRows}, `
    + `public relations ${state.publicRelations}, public functions ${state.publicFunctions}, auth users ${state.authUsers}, storage objects ${state.storageObjects}`
    + ` (empty = none of these)`;
}

/** cardinality tells a row with no recorded text (NULL) from one that recorded an empty array (0). */
export const HISTORY_QUERY = `select coalesce(json_agg(json_build_array(version, name, md5(statements[1]),
  cardinality(statements)) order by version), '[]') from supabase_migrations.schema_migrations`;

/** The one way to run against a history without file text: verify:phase, and the forward and rollback SQL suites. */
export const LEGACY_HISTORY_FLAG = "--allow-legacy-history";

/** Takes LEGACY_HISTORY_FLAG out of an argument list; the caller parses the rest. */
export function takeLegacyHistoryFlag(argv) {
  return { rest: argv.filter((arg) => arg !== LEGACY_HISTORY_FLAG), allowLegacy: argv.includes(LEGACY_HISTORY_FLAG) };
}

/** `[version, name, md5(text), 1]` per file, in order: the rows HISTORY_QUERY reads back. */
export function expectedHistory(migrations) {
  return migrations.map((migration) => [migration.version, migration.name, createHash("md5").update(migration.sql, "utf8").digest("hex"), 1]);
}

/**
 * Compares recorded rows (HISTORY_QUERY's JSON) with the files, row by row, so no
 * field can absorb a boundary. "legacy": versions and names match but every row's
 * statements are NULL, which is how stacks built before statements were recorded look.
 * An empty array is a mismatch: nothing this project runs writes one.
 */
export function compareHistory(recordedJson, migrations) {
  let recorded;
  try { recorded = JSON.parse(recordedJson); } catch { return "mismatch"; }
  const expected = expectedHistory(migrations);
  if (!Array.isArray(recorded) || recorded.length !== expected.length) return "mismatch";
  const same = (a, b) => Array.isArray(a) && a.length === 4 && a.every((value, i) => value === b[i]);
  if (recorded.every((row, i) => same(row, expected[i]))) return "match";
  const legacy = recorded.every((row, i) => Array.isArray(row) && row.length === 4
    && row[0] === expected[i][0] && row[1] === expected[i][1] && row[2] === null && row[3] === null);
  return legacy ? "legacy" : "mismatch";
}

/** One-value reads in the inspected database container, pinned by its id (see pinnedPsql). */
export function pinnedQuery(owned, exec = psql) {
  const run = pinnedPsql(owned, exec);
  return (query) => run(["-At", "-c", query]);
}

/**
 * The recorded history must equal the migration files of this checkout, in order.
 * `read` is required: the caller passes the reader pinned to the container it inspected
 * (pinnedQuery), so the history is never read from whatever container holds the name.
 * A legacy history says nothing about what the files held when they ran, so it is refused
 * unless the caller passes `allowLegacy`. Returns "match" or, with that option, "legacy".
 * @param {(query: string) => string} read
 */
export function assertHistoryMatches(migrations, read, log = console.log, { allowLegacy = false } = {}) {
  if (typeof read !== "function") throw new Error("REFUSING: the history check needs the reader pinned to the inspected container.");
  const result = compareHistory(read(HISTORY_QUERY), migrations);
  if (result === "legacy" && allowLegacy === true) {
    log(`WARNING: migration file text was NOT compared (${LEGACY_HISTORY_FLAG}). schema_migrations matches every version and name but recorded no text, so this stack may have been built from other file contents.`);
    return result;
  }
  if (result === "legacy") {
    throw new Error(`REFUSING: schema_migrations matches every version and name but recorded no file text (the stack was built before that was recorded), so its migrations cannot be compared with this checkout. pnpm verify:phase, db:test:forward and db:test:rollback accept it with ${LEGACY_HISTORY_FLAG}. pnpm db:bootstrap --recreate records the text, and removes this project's volumes, including any data kept there.`);
  }
  if (result !== "match") {
    throw new Error("REFUSING: schema_migrations does not match the migration files of this checkout (versions, names or recorded statements). pnpm db:bootstrap --recreate rebuilds it from empty and removes this project's volumes, including any data kept there.");
  }
  return result;
}
