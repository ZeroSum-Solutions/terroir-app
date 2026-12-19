// Runner-side checks before a live suite (or the agent viewer command) gets its
// variables. Called only while the stack lock is held (see verify-phase.mjs main and
// agent-viewer.mjs).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { forwardMigrations } from "../db/migrations.mjs";
import { assertHistoryMatches, assertOwnedStack, candidateStatus, pinnedPsql, redact, requireNetworkId } from "../db/stack.mjs";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { replayJournal } from "./live-journal.mjs";
import { issueVerification } from "./live-verification.mjs";

const IDENTITY = "select system_identifier from pg_control_system()";

/** The cluster id read over the database URL the suite will be handed. */
function urlSystemIdentifier(dbUrl) {
  const url = new URL(dbUrl);
  const result = spawnSync("psql", ["-X", "-At", "-c", IDENTITY], {
    encoding: "utf8", timeout: 30_000, killSignal: "SIGKILL",
    env: {
      PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port, PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: url.pathname.replace(/^\//, ""), PGCONNECT_TIMEOUT: "10",
    },
  });
  if (result.status !== 0) {
    const why = result.error ? result.error.message : (result.stderr || "").trim().slice(0, 500);
    throw new Error(`REFUSING: the database URL could not be read to confirm its cluster: ${redact(why)}`);
  }
  return result.stdout.trim();
}

/**
 * The readers the runner uses against the real stack, every one inside the database
 * container the ownership check inspected (pinned by id). Tests inject their own.
 * @param {{ containers: Record<string, { id: string }> }} owned
 * @param {(args: string[], input: string | undefined, container: string) => string} [exec] tests inject a recorder
 */
export function stackReaders(owned, exec) {
  const run = pinnedPsql(owned, exec);
  return Object.freeze({
    container: () => run(["-At", "-c", IDENTITY]),
    url: urlSystemIdentifier,
    replay: (sql) => run(["-At", "-f", "-"], sql),
    sql: (sql) => run(["-At", "-f", "-"], sql),
  });
}

/**
 * Every stack-bound run, SQL-only included: the cluster inside the inspected container
 * must be the one behind the canonical database URL. Returns that cluster id.
 */
export function confirmCluster({ log = console.log, read }) {
  const inside = read.container();
  const through = read.url(CANDIDATE.db);
  if (!/^\d+$/.test(inside) || inside !== through) {
    throw new Error("REFUSING: the database URL reaches another cluster than the project's database container.");
  }
  log(`verify:phase stack: cluster ${inside} behind ${new URL(CANDIDATE.db).host} is the project's database container`);
  return inside;
}

/** Replays the undo journal for this cluster (conditional, newest first) and logs it. */
export function recoverLiveJournal({ home, systemIdentifier, log = console.log, run, when }) {
  const result = replayJournal({ home, systemIdentifier, run });
  const kinds = Object.entries(result.kinds).map(([kind, count]) => `${count} ${kind}`).join(", ") || "nothing";
  log(`verify:phase live: journal ${when}: replayed ${result.replayed} recorded change(s) (${kinds}; each restored or already at its prior value) on cluster ${systemIdentifier}`);
  if (result.otherCluster > 0) {
    log(`verify:phase live: journal ${when}: left ${result.otherCluster} entry(ies) recorded on another cluster untouched`);
  }
  return result;
}

/**
 * Confirms the canonical database URL reaches the project's container, replays the
 * undo journal of an interrupted run on that cluster and issues the marker bound to
 * the URLs, the cluster, the network and the containers. Returns the marker and the
 * cluster id. Nothing is replayed and no marker is issued unless both reads agree.
 * @param {{ networkId: string, containers: Record<string, { id: string, startedAt: string }> }} owned
 */
export function verifyLiveTarget(owned, {
  log = console.log, home = process.env.HOME ?? "", read = stackReaders(owned), issue = issueVerification,
} = {}) {
  const inside = confirmCluster({ log, read });
  recoverLiveJournal({ home, systemIdentifier: inside, log, run: read.replay, when: "before the run" });
  const marker = issue({
    home, apiUrl: CANDIDATE.api, dbUrl: CANDIDATE.db, systemIdentifier: inside,
    networkId: owned.networkId, containers: owned.containers,
  });
  log(`verify:phase live: verification marker issued under the stack lock held by pid ${process.pid}`);
  return { marker, systemIdentifier: inside };
}

/**
 * The checks every stack-bound run makes after taking the lock: candidate status,
 * container ownership with exact bindings, and the migration history.
 */
export function checkOwnedStack(log = console.log) {
  const status = candidateStatus();
  log(`verify:phase stack: candidate status ${status.API_URL} and database port ${new URL(status.DB_URL).port}`);
  const networkId = requireNetworkId();
  const containers = assertOwnedStack(networkId);
  log(`verify:phase stack: ${CANDIDATE.project} containers each publish one binding, 127.0.0.1:58321 and 127.0.0.1:58322`);
  const migrations = forwardMigrations(resolve(REPO_ROOT, "supabase/migrations"));
  assertHistoryMatches(migrations);
  log(`verify:phase stack: schema_migrations checked against the ${migrations.length} migration files of this checkout`);
  return { status, networkId, containers };
}
