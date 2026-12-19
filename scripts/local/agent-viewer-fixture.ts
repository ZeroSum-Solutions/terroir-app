// The step of `pnpm agent:viewer` that runs inside the verified live environment.
// Never run it directly: it gets its variables and marker only from
// scripts/local/agent-viewer.mjs, which holds the stack lock and has verified the
// stack, and the shared fixture refuses anything else. Prints no password.
import { viewerPaths } from "./agent-viewer-files.mjs";
import { checkViewer, cleanupViewer, provisionViewer } from "./agent-viewer-steps";

async function main(): Promise<void> {
  const [action, credentialsPath] = process.argv.slice(2);
  const paths = viewerPaths(process.env.HOME ?? "");
  if (action === "provision") await provisionViewer(credentialsPath ?? paths.credentials, paths.run);
  else if (action === "check") await checkViewer(paths.run);
  else if (action === "cleanup") await cleanupViewer(paths.run);
  else throw new Error("usage: agent-viewer-fixture.ts provision [credentials-path] | check | cleanup");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
