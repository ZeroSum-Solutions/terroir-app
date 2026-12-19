// The two steps of `pnpm agent:viewer` that run inside the verified live environment
// (see ./agent-viewer-fixture.ts). Split out so the contracts can run them on a fake
// stack. Prints no password.
import { rmSync } from "node:fs";

import {
  checkPendingPilotFreshRun, checkPilotFreshRun, cleanupPendingPilotFreshRun, cleanupPilotFreshRun,
  createPilotFreshFixture, type PilotFreshDeps, type PilotFreshFixture,
} from "../../src/test/fixtures/pilot-fresh";

import {
  RUN_KIND, credentialsFor, readRunRecord, removeViewerFiles, replaceRunRecord, writeExclusive,
} from "./agent-viewer-files.mjs";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Writes the run record first, as "pending" with the ids it will provision, before
 * any database or Auth write; provisions the viewer; then replaces the record with
 * the complete one and writes the credentials once. If anything fails after the
 * pending record is written, the run is rolled back and the record is removed only
 * once that rollback is confirmed, so a failed rollback (or a killed process) leaves
 * it for `pnpm agent:viewer cleanup`.
 */
export async function provisionViewer(credentialsPath: string, runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  let pending: { runId: string; systemIdentifier: string } | null = null;
  let fixture: PilotFreshFixture;
  try {
    fixture = await createPilotFreshFixture({
      ...deps,
      onPlanned: (run) => {
        writeExclusive(runPath, { kind: RUN_KIND, state: "pending", credentials: credentialsPath, email: `pilot-fresh-${run.runId}-agent@example.test`, run });
        pending = run;
      },
    });
  } catch (error) {
    if (pending === null) throw error;
    // The fixture rolled back what it could; the record goes only once its own cleanup confirms it.
    try {
      const outcome = await cleanupPendingPilotFreshRun(readRunRecord(runPath).run, deps);
      if (outcome.kind !== "removed") throw new Error(`it kept rows (${outcome.kind})`);
    } catch (cleanup) {
      throw new Error(`${message(error)} The pending run record stays at ${runPath} for pnpm agent:viewer cleanup: ${message(cleanup)}`, { cause: error });
    }
    rmSync(runPath, { force: true });
    throw error;
  }
  const viewer = fixture.actors.agent;
  try {
    replaceRunRecord(runPath, { kind: RUN_KIND, state: "complete", credentials: credentialsPath, email: viewer.email, run: fixture.record() });
    writeExclusive(credentialsPath, credentialsFor(viewer));
  } catch (error) {
    const kept = `; the run record stays at ${runPath} for pnpm agent:viewer cleanup`;
    let outcome;
    try {
      outcome = await fixture.cleanup();
    } catch (rollback) {
      throw new Error(`${message(error)} The rollback also failed${kept}: ${message(rollback)}`, { cause: error });
    }
    if (outcome.kind !== "removed") throw new Error(`${message(error)} The rollback kept rows (${outcome.kind})${kept}.`, { cause: error });
    rmSync(runPath, { force: true });
    throw error;
  }
  console.log(`agent:viewer provisioned ${viewer.email} (run ${fixture.runId}); credentials at ${credentialsPath} (mode 0600)`);
  console.log(`agent:viewer workspace: businessId ${fixture.ids.businesses.a} venueId ${fixture.ids.venues.a1}`);
}

/**
 * Checks the whole recorded run against the verified database without changing it:
 * the outer shape, the ids recomputed from the run id, the cluster, and (in one
 * read-only transaction) that every recorded row is still this run's.
 */
export async function checkViewer(runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readRunRecord(runPath);
  if (record.state === "pending") await checkPendingPilotFreshRun(record.run, deps);
  else await checkPilotFreshRun(record.run, deps);
  console.log(`agent:viewer checked the recorded ${record.state} run ${record.run.runId}; nothing was changed`);
}

/** Removes the recorded run, then its files; a kept or failed cleanup keeps the record. */
export async function cleanupViewer(runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readRunRecord(runPath);
  const outcome = record.state === "pending"
    ? await cleanupPendingPilotFreshRun(record.run, deps)
    : await cleanupPilotFreshRun(record.run, deps);
  if (outcome.kind !== "removed") {
    throw new Error(`agent:viewer cleanup kept rows (${outcome.kind}); the run record stays at ${runPath}.`);
  }
  removeViewerFiles(record, runPath);
  console.log(`agent:viewer removed ${record.email} (run ${record.run.runId}) and its files`);
}
