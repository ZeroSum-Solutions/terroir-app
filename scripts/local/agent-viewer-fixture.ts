// The step of `pnpm agent:viewer` that runs inside the verified live environment.
// Never run it directly: it gets its variables and marker only from
// scripts/local/agent-viewer.mjs, which holds the stack lock and has verified the
// stack, and the shared fixture refuses anything else. Prints no password.
import { cleanupPilotFreshRun, createPilotFreshFixture } from "../../src/test/fixtures/pilot-fresh";

import {
  RUN_KIND, credentialsFor, readRunRecord, removeViewerFiles, viewerPaths, writeExclusive,
} from "./agent-viewer-files.mjs";

async function provision(credentialsPath: string, runPath: string): Promise<void> {
  const fixture = await createPilotFreshFixture();
  const viewer = fixture.actors.agent;
  try {
    writeExclusive(runPath, { kind: RUN_KIND, credentials: credentialsPath, email: viewer.email, run: fixture.record() });
    writeExclusive(credentialsPath, credentialsFor(viewer));
  } catch (error) {
    await fixture.cleanup();
    throw error;
  }
  console.log(`agent:viewer provisioned ${viewer.email} (run ${fixture.runId}); credentials at ${credentialsPath} (mode 0600)`);
  const { a } = fixture.ids.businesses;
  console.log(`agent:viewer workspace: businessId ${a} venueId ${fixture.ids.venues.a1}`);
}

async function cleanup(runPath: string): Promise<void> {
  const record = readRunRecord(runPath);
  const outcome = await cleanupPilotFreshRun(record.run);
  if (outcome.kind !== "removed") {
    throw new Error(`agent:viewer cleanup kept rows (${outcome.kind}); the run record stays at ${runPath}.`);
  }
  removeViewerFiles(record, runPath);
  console.log(`agent:viewer removed ${record.email} (run ${record.run.runId}) and its files`);
}

async function main(): Promise<void> {
  const [action, credentialsPath] = process.argv.slice(2);
  const paths = viewerPaths(process.env.HOME ?? "");
  if (action === "provision") await provision(credentialsPath ?? paths.credentials, paths.run);
  else if (action === "cleanup") await cleanup(paths.run);
  else throw new Error("usage: agent-viewer-fixture.ts provision [credentials-path] | cleanup");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
