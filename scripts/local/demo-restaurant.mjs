// `pnpm demo:restaurant provision` and `pnpm demo:restaurant retire`: a believable,
// made-up restaurant on the local stack, with one sign-in for each role
// (docs/runbooks/local-stack.md, "Demo restaurant").
//
// It takes the stack lock and makes the same checks as `pnpm verify:phase` for a live
// suite, then runs scripts/local/demo-restaurant-run.ts with the live variables. Every
// restaurant, wine, delivery and pour is written by a signed-in person through the
// app's own adapters; the service key only makes and blocks the four accounts.
//
// Stock history cannot be deleted by any role, so `retire` blocks the sign-ins and
// takes the staff access away; the restaurant's rows stay in the local database.
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { acquireStackLock } from "../db/lock.mjs";
import { REPO_ROOT, assertCandidateConfig, assertCleanProcessEnvironment } from "./candidate-target.mjs";
import { assertNoDemo, demoPath, readDemoRecord } from "./demo-restaurant-files.mjs";
import { checkOwnedStack, verifyLiveTarget } from "./live-stack.mjs";
import { e2eEnvironment } from "./verify-phase.mjs";

/** The step answers in under a minute; one that reaches this is stopped and reported. */
export const DEMO_STEP_TIMEOUT_MS = 600_000;

/** @param {string[]} argv */
export function parseDemoArgs(argv) {
  if (argv.length !== 1 || (argv[0] !== "provision" && argv[0] !== "retire")) {
    throw new Error("usage: pnpm demo:restaurant provision | pnpm demo:restaurant retire");
  }
  return argv[0];
}

function runStep(action, owned, marker) {
  const result = spawnSync("pnpm", ["exec", "tsx", "scripts/local/demo-restaurant-run.ts", action], {
    cwd: REPO_ROOT, env: e2eEnvironment(owned.status, process.env, marker), stdio: "inherit",
    timeout: DEMO_STEP_TIMEOUT_MS, killSignal: "SIGKILL",
  });
  if (result.signal) throw new Error(`interrupted: the demo step was stopped by ${result.signal}. Run: pnpm demo:restaurant retire`);
  if (result.status !== 0) throw new Error(`demo:restaurant ${action} failed (exit ${result.status})`);
}

/** `verify` and `step` are injectable for the contracts. */
export function runDemo({ action, owned, verify = verifyLiveTarget, step = runStep }) {
  const { marker } = verify(owned, {});
  step(action, owned, marker);
}

export function main(argv = process.argv.slice(2)) {
  assertCleanProcessEnvironment();
  assertCandidateConfig();
  const action = parseDemoArgs(argv);
  const path = demoPath(process.env.HOME ?? "");
  if (action === "provision") assertNoDemo(path);
  else readDemoRecord(path);
  const release = acquireStackLock({ command: `demo:restaurant ${action}`, worktree: REPO_ROOT });
  try {
    runDemo({ action, owned: checkOwnedStack() });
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
