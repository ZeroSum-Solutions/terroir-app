// Runner-side checks before a live suite (or the agent viewer command) gets its
// variables. Called only while the stack lock is held (see verify-phase.mjs main and
// agent-viewer.mjs).
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { forwardMigrations } from "../db/migrations.mjs";
import {
  DATA_DIRECTORY, assertHistoryMatches, assertOwnedStack, candidateStatus, pinnedPsql, pinnedQuery, redact, requireNetworkId,
} from "../db/stack.mjs";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";
import { replayJournal } from "./live-journal.mjs";
import { issueVerification } from "./live-verification.mjs";

const IDENTITY = "select system_identifier from pg_control_system()";
/** Inside the container: the cluster id and the directory the server runs it from. */
const STORAGE = "select system_identifier::text || '|' || current_setting('data_directory') from pg_control_system()";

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
    container: () => run(["-At", "-c", STORAGE]),
    url: urlSystemIdentifier,
    replay: (sql) => run(["-At", "-f", "-"], sql),
    sql: (sql) => run(["-At", "-f", "-"], sql),
  });
}

/**
 * Every stack-bound run, SQL-only included: the cluster inside the inspected container
 * must run from the data directory that the ownership check found on the project's own
 * volume, and must be the one behind the canonical database URL. Together with
 * assertOwnedStack (the data directory is mounted from that volume and nothing else),
 * this ties the cluster the suites reach to the project's synthetic storage, not just
 * to some cluster both reads agree on. Returns that cluster id.
 */
export function confirmCluster({ log = console.log, read }) {
  const [inside, directory, ...rest] = String(read.container()).split("|");
  if (rest.length > 0 || directory !== DATA_DIRECTORY) {
    throw new Error(`REFUSING: the database container's cluster does not run from ${DATA_DIRECTORY}, the directory on the project's volume.`);
  }
  const through = read.url(CANDIDATE.db);
  if (!/^\d+$/.test(inside) || inside !== through) {
    throw new Error("REFUSING: the database URL reaches another cluster than the project's database container.");
  }
  log(`verify:phase stack: cluster ${inside} behind ${new URL(CANDIDATE.db).host} runs from ${DATA_DIRECTORY} on the project's volume`);
  return inside;
}

/** Replays the undo journal for this cluster (conditional, newest first) and logs what it did. */
export function recoverLiveJournal({ home, systemIdentifier, log = console.log, run, when }) {
  const result = replayJournal({ home, systemIdentifier, run });
  const kinds = Object.entries(result.kinds).map(([kind, count]) => `${count} ${kind}`).join(", ") || "nothing";
  log(`verify:phase live: journal ${when}: restored ${result.restored}, already at prior ${result.already}, ${result.kept ? `kept (not restorable) ${result.kept}, ` : ""}absent ${result.absent} of ${result.replayed} recorded change(s) (${kinds}) on cluster ${systemIdentifier}`);
  if (result.otherCluster > 0) {
    log(`verify:phase live: journal ${when}: left ${result.otherCluster} entry(ies) recorded on another cluster untouched`);
  }
  return result;
}

/**
 * Confirms the canonical database URL reaches the project's container and storage,
 * issues the marker bound to the URLs, the cluster, the network and the containers,
 * runs `beforeReplay` (a read-only check of what the caller is about to act on; a
 * throw stops everything), then replays the undo journal of an interrupted run on that
 * cluster. Nothing is replayed unless the reads agree and `beforeReplay` passed.
 * Returns the marker and the cluster id.
 * @param {{ networkId: string, containers: Record<string, { id: string, startedAt: string }> }} owned
 */
export function verifyLiveTarget(owned, {
  log = console.log, home = process.env.HOME ?? "", read = stackReaders(owned), issue = issueVerification,
  beforeReplay = () => undefined,
} = {}) {
  const inside = confirmCluster({ log, read });
  const marker = issue({
    home, apiUrl: CANDIDATE.api, dbUrl: CANDIDATE.db, systemIdentifier: inside,
    networkId: owned.networkId, containers: owned.containers,
  });
  log(`verify:phase live: verification marker issued under the stack lock held by pid ${process.pid}`);
  beforeReplay(marker);
  recoverLiveJournal({ home, systemIdentifier: inside, log, run: read.replay, when: "before the run" });
  return { marker, systemIdentifier: inside };
}

/**
 * The checks every stack-bound run makes after taking the lock: candidate status,
 * container ownership with exact bindings, and the migration history. Only verify:phase
 * passes `allowLegacy` (see assertHistoryMatches); every other caller stays strict. Tests
 * replace the reads.
 */
export function checkOwnedStack(log = console.log, { allowLegacy = false } = {}, {
  candidate = candidateStatus, network = requireNetworkId, inspect = assertOwnedStack, query = pinnedQuery,
} = {}) {
  const status = candidate();
  log(`verify:phase stack: candidate status ${status.API_URL} and database port ${new URL(status.DB_URL).port}`);
  const networkId = network();
  const containers = inspect(networkId);
  log(`verify:phase stack: ${CANDIDATE.project} containers each publish one binding, 127.0.0.1:58321 and 127.0.0.1:58322`);
  const migrations = forwardMigrations(resolve(REPO_ROOT, "supabase/migrations"));
  const history = assertHistoryMatches(migrations, query({ containers }), log, { allowLegacy });
  log(`verify:phase stack: schema_migrations checked against the ${migrations.length} migration files of this checkout${history === "legacy" ? " by version and name only" : ""}`);
  return { status, networkId, containers };
}

/**
 * After a browser run: the endpoints must still be the containers inspected before it,
 * never restarted or recreated, on the same network and volume, with the same cluster
 * behind the database URL. The app server and the browser make no per-request check,
 * so this is what says every request of the run reached the stack that was checked.
 * @param {{ networkId: string, containers: Record<string, { id: string, startedAt: string, volume?: string }> }} owned
 * @param {string} systemIdentifier the cluster id read before the run
 */
export function assertStackUnchanged(owned, systemIdentifier, { log = console.log, read, networkId = requireNetworkId, inspect = undefined }) {
  const network = networkId();
  if (network !== owned.networkId) throw new Error("REFUSING: the stack changed during the run: its network was recreated.");
  const now = assertOwnedStack(network, inspect);
  for (const [name, before] of Object.entries(owned.containers)) {
    const changed = ["id", "startedAt", "volume"].filter((key) => now[name]?.[key] !== before[key]);
    if (changed.length) throw new Error(`REFUSING: the stack changed during the run: ${name} has another ${changed.join(", ")} than before it.`);
  }
  if (confirmCluster({ log, read }) !== systemIdentifier) {
    throw new Error("REFUSING: the stack changed during the run: the database URL reaches another cluster than before it.");
  }
  log("verify:phase stack: the same containers, start times and cluster after the browser run");
}
