// The two steps of `pnpm agent:viewer` that run inside the verified live environment
// (see ./agent-viewer-fixture.ts). Split out so the contracts can run them on a fake
// stack. Prints no password.
import { rmSync } from "node:fs";

import {
  checkPilotFreshRun, cleanupPilotFreshRun, createPilotFreshFixture, type PilotFreshDeps,
} from "../../src/test/fixtures/pilot-fresh";

import {
  RUN_KIND, credentialsFor, readRunRecord, removeViewerFiles, writeExclusive,
} from "./agent-viewer-files.mjs";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Provisions the viewer, then writes the run record and the credentials, each once.
 * If a write fails, the run is rolled back; the run record this call wrote is removed
 * only once that rollback is confirmed, so a failed rollback leaves it for
 * `pnpm agent:viewer cleanup` to retry.
 */
export async function provisionViewer(credentialsPath: string, runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const fixture = await createPilotFreshFixture(deps);
  const viewer = fixture.actors.agent;
  let wroteRecord = false;
  try {
    writeExclusive(runPath, { kind: RUN_KIND, credentials: credentialsPath, email: viewer.email, run: fixture.record() });
    wroteRecord = true;
    writeExclusive(credentialsPath, credentialsFor(viewer));
  } catch (error) {
    const kept = wroteRecord ? `; the run record stays at ${runPath} for pnpm agent:viewer cleanup` : "";
    let outcome;
    try {
      outcome = await fixture.cleanup();
    } catch (rollback) {
      throw new Error(`${message(error)} The rollback also failed${kept}: ${message(rollback)}`, { cause: error });
    }
    if (outcome.kind !== "removed") throw new Error(`${message(error)} The rollback kept rows (${outcome.kind})${kept}.`, { cause: error });
    if (wroteRecord) rmSync(runPath, { force: true });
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
  await checkPilotFreshRun(record.run, deps);
  console.log(`agent:viewer checked the recorded run ${record.run.runId}; nothing was changed`);
}

/** Removes the recorded run, then its files; a kept or failed cleanup keeps the record. */
export async function cleanupViewer(runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readRunRecord(runPath);
  const outcome = await cleanupPilotFreshRun(record.run, deps);
  if (outcome.kind !== "removed") {
    throw new Error(`agent:viewer cleanup kept rows (${outcome.kind}); the run record stays at ${runPath}.`);
  }
  removeViewerFiles(record, runPath);
  console.log(`agent:viewer removed ${record.email} (run ${record.run.runId}) and its files`);
}
