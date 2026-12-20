// `pnpm agent:viewer provision [--out=<absolute path>]` and `pnpm agent:viewer cleanup`:
// the supported way to make (and remove) the synthetic agent viewer the agent CLI and
// MCP server sign in as (docs/runbooks/agent-mcp.md).
//
// It takes the stack lock and makes the same checks as `pnpm verify:phase` for a live
// suite: candidate status, both containers with their one 127.0.0.1 binding, the
// migration history and the cluster behind the database URL, then issues the marker.
// For cleanup it then checks the whole run record read-only, before the undo journal
// replay and before any cleanup write. Only then does it run scripts/local/agent-viewer-fixture.ts with the live variables;
// that step uses the shared fixture, whose every owner statement and Auth admin batch
// re-checks the marker, the lock and the cluster. The lock is released on exit, so the
// viewer outlives the command; `cleanup` takes the lock again and removes exactly the
// run it recorded.
import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { acquireStackLock } from "../db/lock.mjs";
import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { assertCanProvision, readRunRecord, viewerPaths } from "./agent-viewer-files.mjs";
import { checkOwnedStack, verifyLiveTarget } from "./live-stack.mjs";
import { e2eEnvironment } from "./verify-phase.mjs";

/** @param {string[]} argv */
export function parseViewerArgs(argv) {
  const [action, ...rest] = argv;
  if (action !== "provision" && action !== "cleanup") {
    throw new Error("usage: pnpm agent:viewer provision [--out=<absolute path>] | pnpm agent:viewer cleanup");
  }
  let out;
  for (const arg of rest) {
    const match = /^--out=(.+)$/.exec(arg);
    if (action !== "provision" || !match || !isAbsolute(match[1])) {
      throw new Error(`REFUSING: ${arg} is not accepted. The only flag is --out=<absolute path> (provision).`);
    }
    out = match[1];
  }
  return { action, out };
}

/**
 * The bound on one fixture step. A step signs in, writes or removes one synthetic
 * viewer and answers in well under a minute; a step that reaches it is killed and
 * reported as interrupted, and the lock is released on the way out.
 */
export const VIEWER_STEP_TIMEOUT_MS = 600_000;

/** Runs one fixture step (`check`, `provision` or `cleanup`) in the verified live environment. */
function runStep(step, args, owned, marker) {
  const argv = ["exec", "tsx", "scripts/local/agent-viewer-fixture.ts", step, ...args];
  const result = spawnSync("pnpm", argv, { cwd: REPO_ROOT, env: e2eEnvironment(owned.status, process.env, marker), stdio: "inherit",
    timeout: VIEWER_STEP_TIMEOUT_MS, killSignal: "SIGKILL" });
  if (result.signal) throw new Error(`interrupted: the viewer step was stopped by ${result.signal}`);
  if (result.status !== 0) throw new Error(`agent:viewer ${step} failed (exit ${result.status})`);
}

/**
 * Verifies the target and runs the action. For `cleanup`, the whole run record is
 * checked against the verified database (read-only) after the marker is issued and
 * before the undo journal is replayed: a rejected record changes nothing, not even
 * through the replay. `verify` and `step` are injectable for the contracts.
 */
export function runViewer({ action, out, owned, verify = verifyLiveTarget, step = runStep }) {
  const beforeReplay = action === "cleanup" ? (marker) => step("check", [], owned, marker) : undefined;
  const { marker } = verify(owned, beforeReplay ? { beforeReplay } : {});
  step(action, out ? [out] : [], owned, marker);
}

export function main(argv = process.argv.slice(2)) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const { action, out } = parseViewerArgs(argv);
  const home = process.env.HOME ?? "";
  const paths = viewerPaths(home);
  if (action === "provision") assertCanProvision({ credentials: out ?? paths.credentials, run: paths.run });
  else readRunRecord(paths.run);
  const release = acquireStackLock({ command: `agent:viewer ${action}`, worktree: REPO_ROOT });
  try {
    console.log(`verify:phase stack: lock held by pid ${process.pid}`);
    runViewer({ action, out, owned: checkOwnedStack() });
  } finally {
    release();
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
