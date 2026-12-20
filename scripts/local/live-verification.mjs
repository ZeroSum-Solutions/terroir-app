// The guard between a live Vitest or Playwright suite and the database it writes to.
//
// `pnpm verify:phase` is the only runner that may hand a suite the live variables
// (RUN_PILOT_FRESH_LIVE_TESTS and FRESH_CANDIDATE_*). Before it does, it holds the
// host-wide stack lock and has checked the candidate status, the project's containers
// and their one 127.0.0.1 binding each, the migration history and the cluster reached
// through the database URL. It then writes a record into the held lock directory: a
// random marker, the URLs, the cluster id, the network and each container's identity.
// It passes the marker to the suite alone.
//
// The suite side checks that record again before every owner statement and every
// mutating HTTP request (`assertStillVerified`): the marker matches, the lock is still
// held by the live runner that wrote it (same pid AND same process start time, so a
// reused pid does not pass), the URLs are the verified ones and the whole record is
// unchanged since the suite first read it. Before an HTTP mutation it also inspects
// the two containers again and requires the same ids, start times and database volume. Every owner
// statement additionally runs `clusterGuardSql` inside its own transaction, so a
// statement that reaches any other cluster raises before it changes anything. The
// record is removed with the lock when the runner exits.
//
// This module reads and writes files under $HOME/.cache/terroir-rebuild and runs
// `docker inspect` (containers) and `ps -o lstart= -p <pid>` (one process's start
// time, no command line); it never connects to a database.
import { spawnSync } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockDirFor, pidAlive } from "../db/lock.mjs";
import { assertOwnedStack, inspectStackObject } from "../db/stack.mjs";

export const VERIFICATION_VARIABLE = "TERROIR_LIVE_VERIFICATION";
export const RECORD_NAME = "live-verified.json";
/** The shared fixture's synthetic id block (FRESH_ID_PREFIX in src/test/fixtures/pilot-fresh-env.ts). */
export const FIXTURE_ID_BLOCK = "f153a000";
const CLUSTER_ID = /^\d{1,20}$/;
const LIVE_FLAG = "RUN_PILOT_FRESH_LIVE_TESTS";
const NONCE = /^[0-9a-f]{64}$/;

/** True when the environment carries the live flag or any fresh candidate variable. */
export function handedLiveVariables(env) {
  return (env[LIVE_FLAG] !== undefined && env[LIVE_FLAG] !== "")
    || Object.keys(env).some((key) => key.startsWith("FRESH_CANDIDATE_") && Boolean(env[key]));
}

function readRecord(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

/**
 * The start time of one process, or null when it is not running. Prints only the
 * start time column for that pid, never a command line.
 * @param {number} pid
 */
export function processStartTime(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8", timeout: 5_000, killSignal: "SIGKILL", env: { PATH: process.env.PATH, LC_ALL: "C" },
  });
  const value = result.status === 0 ? result.stdout.trim() : "";
  return value || null;
}

function refuse(reason) {
  return new Error(`REFUSING: ${reason} Run live suites only through: pnpm verify:phase <path-to-live-suite>`);
}

/**
 * The statement every owner transaction runs first: it raises unless the session
 * is connected to the cluster the runner verified.
 * @param {string} systemIdentifier
 */
export function clusterGuardSql(systemIdentifier) {
  if (!CLUSTER_ID.test(systemIdentifier ?? "")) throw new Error("REFUSING: the verified cluster id must be a number.");
  return `DO $cluster_guard$
BEGIN
  IF (SELECT system_identifier::text FROM pg_control_system()) <> '${systemIdentifier}' THEN
    RAISE EXCEPTION 'CLUSTER_MISMATCH: this session is not connected to the verified cluster';
  END IF;
END
$cluster_guard$;`;
}

/**
 * Runner side: write the record into the lock this pid holds and return the marker.
 * @param {{ home: string, pid?: number, apiUrl: string, dbUrl: string, systemIdentifier: string,
 *   networkId: string, containers: Record<string, { id: string, startedAt: string, volume?: string }>,
 *   started?: (pid: number) => string | null }} input
 */
export function issueVerification({
  home, pid = process.pid, apiUrl, dbUrl, systemIdentifier, networkId, containers, started = processStartTime,
}) {
  const dir = lockDirFor(home);
  const owner = readRecord(join(dir, "owner.json"));
  if (!owner || owner.pid !== pid) throw new Error(`REFUSING: pid ${pid} does not hold the stack lock at ${dir}.`);
  if (!CLUSTER_ID.test(systemIdentifier ?? "")) throw new Error("REFUSING: the verified cluster id must be a number.");
  if (typeof networkId !== "string" || !networkId || !containers || typeof containers !== "object") {
    throw new Error("REFUSING: a verification record needs the network and container identity.");
  }
  // The start time goes in this record, not in owner.json: the lock is host-wide and
  // other checkouts write owner.json with an older lock module.
  const pidStartedAt = started(pid);
  if (typeof pidStartedAt !== "string" || !pidStartedAt) throw new Error(`REFUSING: the start time of pid ${pid} could not be read.`);
  const nonce = randomBytes(32).toString("hex");
  const record = {
    nonce, pid, pidStartedAt, apiUrl, dbUrl, systemIdentifier, networkId, containers, issuedAt: new Date().toISOString(),
  };
  const staged = join(dir, `${RECORD_NAME}.${pid}.tmp`);
  writeFileSync(staged, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(staged, join(dir, RECORD_NAME));
  return nonce;
}

/**
 * Suite side. Returns false for an ordinary run (no live variables) and the runner's
 * record for a verified live run; throws for anything else.
 * @param {Record<string, string | undefined>} env
 * @param {{ alive?: (pid: number) => boolean, started?: (pid: number) => string | null }} [options]
 */
export function assertVerifiedLiveEnvironment(env, { alive = pidAlive, started = processStartTime } = {}) {
  if (!handedLiveVariables(env)) return false;
  const marker = env[VERIFICATION_VARIABLE] ?? "";
  if (!NONCE.test(marker)) throw refuse("live variables without the verification marker.");
  const dir = lockDirFor(env.HOME ?? "");
  const owner = readRecord(join(dir, "owner.json"));
  const record = readRecord(join(dir, RECORD_NAME));
  if (!owner || !record || typeof record.nonce !== "string" || !NONCE.test(record.nonce)) {
    throw refuse(`no verification record under a held stack lock at ${dir}.`);
  }
  if (!timingSafeEqual(Buffer.from(record.nonce), Buffer.from(marker))) {
    throw refuse("the verification marker does not match the runner's record.");
  }
  if (owner.pid !== record.pid) throw refuse("the stack lock is held by another process than the verifying runner.");
  if (!alive(owner.pid)) throw refuse("the verifying runner is not running; its lock was left behind.");
  if (typeof record.pidStartedAt !== "string" || started(owner.pid) !== record.pidStartedAt) {
    throw refuse("the process holding the lock is not the verifying runner (its start time differs).");
  }
  if (env.FRESH_CANDIDATE_API_URL !== record.apiUrl || env.FRESH_CANDIDATE_DB_URL !== record.dbUrl) {
    throw refuse("the API or database URL handed to this suite is not the ones the runner verified.");
  }
  if (!CLUSTER_ID.test(record.systemIdentifier ?? "")) throw refuse("the verification record has no cluster id.");
  return record;
}

const IDENTITY_KEYS = ["nonce", "pid", "pidStartedAt", "apiUrl", "dbUrl", "systemIdentifier", "networkId", "containers", "issuedAt"];

/** The complete issued identity, in a fixed key order, for an exact comparison. */
export function issuedIdentity(record) {
  return JSON.stringify(IDENTITY_KEYS.map((key) => [key, key === "containers"
    ? Object.entries(record?.containers ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => [name, value?.id, value?.startedAt, value?.volume ?? null])
    : record?.[key]]));
}

/**
 * Suite side, before each owner statement or HTTP mutation. `captured` is the record
 * the suite read first; any later change to any part of the issued identity (marker,
 * runner pid and start time, URLs, cluster, network, containers, issue time) refuses.
 * With `containers`, the two containers must still be the ones the runner inspected
 * (same ids, start times and database volume, one 127.0.0.1 binding each).
 * @param {Record<string, string | undefined>} env
 * @param {Record<string, any>} captured
 * @param {{ alive?: (pid: number) => boolean, started?: (pid: number) => string | null,
 *   containers?: boolean, inspect?: (name: string, kind?: string) => any }} [options]
 */
export function assertStillVerified(env, captured, {
  alive = pidAlive, started = processStartTime, containers = false, inspect = inspectStackObject,
} = {}) {
  const record = assertVerifiedLiveEnvironment(env, { alive, started });
  if (!record) throw refuse("the live variables are gone.");
  if (issuedIdentity(record) !== issuedIdentity(captured)) {
    throw refuse("the verification record changed after this suite started.");
  }
  if (containers) {
    let seen;
    try {
      seen = assertOwnedStack(record.networkId, inspect);
    } catch (error) {
      throw refuse(`the project's containers no longer pass the ownership check (${error.message})`);
    }
    for (const [name, expected] of Object.entries(record.containers ?? {})) {
      if (seen[name]?.id !== expected?.id || seen[name]?.startedAt !== expected?.startedAt
        || (seen[name]?.volume ?? null) !== (expected?.volume ?? null)) {
        throw refuse(`${name} is not the container the runner verified.`);
      }
    }
    if (Object.keys(seen).some((name) => !record.containers?.[name])) throw refuse("the verification record lacks a container identity.");
  }
  return record;
}
