// Runner-side checks before `pnpm verify:phase` hands a live suite its variables.
// Called only after the stack lock is held and the candidate status, container
// ownership and migration history have been checked (see verify-phase.mjs main).
import { spawnSync } from "node:child_process";

import { psql, redact } from "../db/stack.mjs";
import { FIXTURE_ID_BLOCK, issueVerification, liveRepairSql, parseRepairCounts } from "./live-verification.mjs";

const IDENTITY = "select system_identifier from pg_control_system()";

/** The cluster id read inside the project's database container. */
function containerSystemIdentifier() {
  return psql(["-At", "-c", IDENTITY]);
}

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
 * Confirms the database URL reaches the project's container, repairs what an
 * interrupted live run left switched, and issues the marker. Returns the marker.
 * @param {{ API_URL: string, DB_URL: string }} status
 */
export function verifyLiveTarget(status, { log = console.log, home = process.env.HOME ?? "" } = {}) {
  const inside = containerSystemIdentifier();
  const through = urlSystemIdentifier(status.DB_URL);
  if (!/^\d+$/.test(inside) || inside !== through) {
    throw new Error("REFUSING: the database URL reaches another cluster than the project's database container.");
  }
  log(`verify:phase live: cluster ${inside} behind the database URL is the project's database container`);
  const repaired = parseRepairCounts(psql(["-At", "-f", "-"], liveRepairSql(FIXTURE_ID_BLOCK)));
  log(`verify:phase live: recovery reactivated ${repaired.places} place(s) and reset ${repaired.grants} venue grant(s) in the ${FIXTURE_ID_BLOCK} fixture block`);
  const marker = issueVerification({ home, apiUrl: status.API_URL, dbUrl: status.DB_URL, systemIdentifier: inside });
  log(`verify:phase live: verification marker issued under the stack lock held by pid ${process.pid}`);
  return marker;
}
