// The two steps of `pnpm agent:viewer` that run inside the verified live environment
// (see ./agent-viewer-fixture.ts). Split out so the contracts can run them on a fake
// stack. Prints no password.
import { rmSync } from "node:fs";

import {
  checkPendingPilotFreshRun, checkPilotFreshRun, cleanupPendingPilotFreshRun, cleanupPilotFreshRun,
  createPilotFreshFixture, type PilotFreshDeps, type PilotFreshFixture,
} from "../../src/test/fixtures/pilot-fresh";
import { checkPilotFreshWitnesses, removePilotFreshWitnesses } from "../../src/test/fixtures/pilot-fresh-witnesses";

import {
  RUN_KIND, credentialsFor, readRunRecord, recordWitness, removeViewerFiles, replaceRunRecord, writeExclusive,
} from "./agent-viewer-files.mjs";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The deps with each witness token added to the run record before its witness is written. */
const recording = (runPath: string, deps: PilotFreshDeps): PilotFreshDeps => ({
  ...deps,
  onWitness: (token) => recordWitness(runPath, token),
});

/** Removes the witnesses the run record names (a killed batch leaves its witness). */
const removeRecordedWitnesses = (runPath: string, deps: PilotFreshDeps) => removePilotFreshWitnesses(readRunRecord(runPath).witnesses, deps);

/**
 * Writes the run record first, as "pending" with the ids it will provision, before
 * any database or Auth write; provisions the viewer; then replaces the record with
 * the complete one and writes the credentials once. If anything fails after the
 * pending record is written, the run is rolled back and the record is removed only
 * once that rollback is confirmed, so a failed rollback (or a killed process) leaves
 * it for `pnpm agent:viewer cleanup`. Each witness token is added to the record
 * before its witness is written, and the record goes only once those are gone too.
 */
export async function provisionViewer(credentialsPath: string, runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  let pending: { runId: string; systemIdentifier: string } | null = null;
  let fixture: PilotFreshFixture;
  const recorded = recording(runPath, deps);
  try {
    fixture = await createPilotFreshFixture({
      ...recorded,
      onPlanned: (run) => {
        writeExclusive(runPath, { kind: RUN_KIND, state: "pending", credentials: credentialsPath, email: `pilot-fresh-${run.runId}-agent@example.test`, run, witnesses: [] });
        pending = run;
      },
    });
  } catch (error) {
    if (pending === null) throw error;
    // The fixture rolled back what it could; the record goes only once its own cleanup confirms it.
    try {
      const outcome = await cleanupPendingPilotFreshRun(readRunRecord(runPath).run, recorded);
      if (outcome.kind !== "removed") throw new Error(`it kept rows (${outcome.kind})`);
      await removeRecordedWitnesses(runPath, deps);
    } catch (cleanup) {
      throw new Error(`${message(error)} The pending run record stays at ${runPath} for pnpm agent:viewer cleanup: ${message(cleanup)}`, { cause: error });
    }
    rmSync(runPath, { force: true });
    throw error;
  }
  const viewer = fixture.actors.agent;
  try {
    const { witnesses } = readRunRecord(runPath);
    replaceRunRecord(runPath, { kind: RUN_KIND, state: "complete", credentials: credentialsPath, email: viewer.email, run: fixture.record(), witnesses });
    writeExclusive(credentialsPath, credentialsFor(viewer));
  } catch (error) {
    const kept = `; the run record stays at ${runPath} for pnpm agent:viewer cleanup`;
    let outcome;
    try {
      outcome = await fixture.cleanup();
      if (outcome.kind === "removed") await removeRecordedWitnesses(runPath, deps);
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
 * read-only transaction) that every recorded row is still this run's, and that each
 * recorded witness still present is the witness its token names.
 */
export async function checkViewer(runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readRunRecord(runPath);
  if (record.state === "pending") await checkPendingPilotFreshRun(record.run, deps);
  else await checkPilotFreshRun(record.run, deps);
  const present = await checkPilotFreshWitnesses(record.witnesses, deps);
  console.log(`agent:viewer checked the recorded ${record.state} run ${record.run.runId} and ${present} leftover witness(es); nothing was changed`);
}

/**
 * Removes the recorded run, then the recorded witnesses, then its files; a refused,
 * kept or failed step keeps the record. The witnesses are checked before the run.
 */
export async function cleanupViewer(runPath: string, deps: PilotFreshDeps = {}): Promise<void> {
  const record = readRunRecord(runPath);
  await checkPilotFreshWitnesses(record.witnesses, deps);
  const recorded = recording(runPath, deps);
  const outcome = record.state === "pending"
    ? await cleanupPendingPilotFreshRun(record.run, recorded)
    : await cleanupPilotFreshRun(record.run, recorded);
  if (outcome.kind !== "removed") {
    throw new Error(`agent:viewer cleanup kept rows (${outcome.kind}); the run record stays at ${runPath}.`);
  }
  await removeRecordedWitnesses(runPath, deps);
  removeViewerFiles(record, runPath);
  console.log(`agent:viewer removed ${record.email} (run ${record.run.runId}) and its files`);
}
