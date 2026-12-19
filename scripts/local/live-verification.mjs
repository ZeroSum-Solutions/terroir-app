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
// The suite side checks that record again before every owner statement and every Auth
// administrative batch (`assertStillVerified`): the marker matches, the lock is still
// held by the live runner that wrote it, the URLs are the verified ones and the cluster
// id has not changed since the suite first read it. Before an administrative batch it
// also inspects the two containers again and requires the same ids and start times.
// Every owner statement additionally runs `clusterGuardSql` inside its own
// transaction, so a statement that reaches any other cluster raises before it changes
// anything. The record is removed with the lock when the runner exits.
//
// This module reads and writes files under $HOME/.cache/terroir-rebuild and, for the
// container check, runs `docker inspect`; it never connects to a database.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockDirFor, pidAlive } from "../db/lock.mjs";
import { assertOwnedStack, inspectContainer } from "../db/stack.mjs";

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
 *   networkId: string, containers: Record<string, { id: string, startedAt: string }> }} input
 */
export function issueVerification({ home, pid = process.pid, apiUrl, dbUrl, systemIdentifier, networkId, containers }) {
  const dir = lockDirFor(home);
  const owner = readRecord(join(dir, "owner.json"));
  if (!owner || owner.pid !== pid) throw new Error(`REFUSING: pid ${pid} does not hold the stack lock at ${dir}.`);
  if (!CLUSTER_ID.test(systemIdentifier ?? "")) throw new Error("REFUSING: the verified cluster id must be a number.");
  if (typeof networkId !== "string" || !networkId || !containers || typeof containers !== "object") {
    throw new Error("REFUSING: a verification record needs the network and container identity.");
  }
  const nonce = randomBytes(32).toString("hex");
  const record = { nonce, pid, apiUrl, dbUrl, systemIdentifier, networkId, containers, issuedAt: new Date().toISOString() };
  const staged = join(dir, `${RECORD_NAME}.${pid}.tmp`);
  writeFileSync(staged, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(staged, join(dir, RECORD_NAME));
  return nonce;
}

/**
 * Suite side. Returns false for an ordinary run (no live variables) and the runner's
 * record for a verified live run; throws for anything else.
 * @param {Record<string, string | undefined>} env
 * @param {{ alive?: (pid: number) => boolean }} [options]
 */
export function assertVerifiedLiveEnvironment(env, { alive = pidAlive } = {}) {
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
  if (env.FRESH_CANDIDATE_API_URL !== record.apiUrl || env.FRESH_CANDIDATE_DB_URL !== record.dbUrl) {
    throw refuse("the API or database URL handed to this suite is not the ones the runner verified.");
  }
  if (!CLUSTER_ID.test(record.systemIdentifier ?? "")) throw refuse("the verification record has no cluster id.");
  return record;
}

/**
 * Suite side, before each owner statement or administrative batch. `captured` is
 * the record the suite read first; any later change of marker, lock holder, runner,
 * URLs or cluster refuses. With `containers`, the two containers must still be the
 * ones the runner inspected (same ids and start times, one 127.0.0.1 binding each).
 * @param {Record<string, string | undefined>} env
 * @param {{ nonce: string, systemIdentifier: string }} captured
 * @param {{ alive?: (pid: number) => boolean, containers?: boolean, inspect?: (name: string) => any }} [options]
 */
export function assertStillVerified(env, captured, { alive = pidAlive, containers = false, inspect = inspectContainer } = {}) {
  const record = assertVerifiedLiveEnvironment(env, { alive });
  if (!record) throw refuse("the live variables are gone.");
  if (record.nonce !== captured.nonce || record.systemIdentifier !== captured.systemIdentifier) {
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
      if (seen[name]?.id !== expected?.id || seen[name]?.startedAt !== expected?.startedAt) {
        throw refuse(`${name} is not the container the runner verified.`);
      }
    }
    if (Object.keys(seen).some((name) => !record.containers?.[name])) throw refuse("the verification record lacks a container identity.");
  }
  return record;
}
