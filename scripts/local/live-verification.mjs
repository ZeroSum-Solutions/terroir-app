// The guard between a live Vitest or Playwright suite and the database it writes to.
//
// `pnpm verify:phase` is the only runner that may hand a suite the live variables
// (RUN_PILOT_FRESH_LIVE_TESTS and FRESH_CANDIDATE_*). Before it does, it holds the
// host-wide stack lock and has checked the candidate status, the project's containers
// and loopback ports, the migration history and the cluster reached through the
// database URL. It then writes a record with a random marker into the held lock
// directory and passes the marker to the suite alone.
//
// The suite side (`assertVerifiedLiveEnvironment`, called by the shared fixture before
// any write) refuses unless the marker matches that record, the lock is still held by
// the runner that wrote it, that runner is alive and the URLs it was handed are the
// ones the runner checked. A suite given the variables any other way fails; it never
// skips into writes. The record is removed with the lock when the runner exits.
//
// This module only reads and writes files under $HOME/.cache/terroir-rebuild; it
// never connects to a database.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockDirFor, pidAlive } from "../db/lock.mjs";

export const VERIFICATION_VARIABLE = "TERROIR_LIVE_VERIFICATION";
export const RECORD_NAME = "live-verified.json";
/** The shared fixture's synthetic id block (FRESH_ID_PREFIX in src/test/fixtures/pilot-fresh-env.ts). */
export const FIXTURE_ID_BLOCK = "f153a000";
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
 * Runner side: write the record into the lock this pid holds and return the marker.
 * @param {{ home: string, pid?: number, apiUrl: string, dbUrl: string, systemIdentifier: string }} input
 */
export function issueVerification({ home, pid = process.pid, apiUrl, dbUrl, systemIdentifier }) {
  const dir = lockDirFor(home);
  const owner = readRecord(join(dir, "owner.json"));
  if (!owner || owner.pid !== pid) throw new Error(`REFUSING: pid ${pid} does not hold the stack lock at ${dir}.`);
  const nonce = randomBytes(32).toString("hex");
  const record = { nonce, pid, apiUrl, dbUrl, systemIdentifier, issuedAt: new Date().toISOString() };
  const staged = join(dir, `${RECORD_NAME}.${pid}.tmp`);
  writeFileSync(staged, `${JSON.stringify(record)}\n`, { mode: 0o600 });
  renameSync(staged, join(dir, RECORD_NAME));
  return nonce;
}

/**
 * Suite side. Returns false for an ordinary run (no live variables) and true for a
 * verified live run; throws for anything else.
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
  return true;
}

/**
 * Recovery after an interrupted run. The agent live suites switch one place off and
 * add can_service/can_count to one venue grant, and restore both in `finally`; a
 * killed worker skips `finally`. Provisioning never creates an inactive place or a
 * venue grant with either flag, so any such row inside the fixture's id block is a
 * leftover. This puts those rows back; it changes nothing outside the block.
 * @param {string} prefix the fixture's eight-hex-digit id block
 */
export function liveRepairSql(prefix) {
  if (!/^[0-9a-f]{8}$/.test(prefix)) throw new Error("REFUSING: the repair prefix must be one eight-hex-digit id block.");
  const block = `'${prefix}-%'`;
  return `with places as (
  update public.custody_locations set active = true
  where active = false and venue_id::text like ${block}
  returning id
), grants as (
  update public.scope_grants set can_service = false, can_count = false
  where scope_kind = 'venue' and id::text like ${block} and (can_service or can_count)
  returning id
)
select (select count(*) from places) || '|' || (select count(*) from grants);
`;
}

/** @param {string} output */
export function parseRepairCounts(output) {
  const match = /^(\d+)\|(\d+)$/.exec(output.trim());
  if (!match) throw new Error(`live repair returned an unexpected result: ${JSON.stringify(output.slice(0, 80))}`);
  return { places: Number(match[1]), grants: Number(match[2]) };
}
