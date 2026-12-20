// The live run selects exactly the admitted suites (docs/runbooks/local-stack.md).
//
// Vitest reads each positional path as a case-insensitive substring filter, so
// `src/a-live.test.ts` also selects `src/a-live.test.tsx` and
// `src/x/src/a-live.test.ts`. Before the lock, the runner asks Vitest itself which
// files those paths select (`vitest list --filesOnly`, which imports no test file
// and gets no live variables) and refuses the run unless that is exactly the
// admitted set. After the run, the report must name the same files
// (`analyzeVitest(..., { exact: true })` in ./verify-phase.mjs).

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

import { REPO_ROOT } from "./candidate-target.mjs";

/** Node options for the live test workers: no eval, no new Function, no code built from strings. */
export const LIVE_WORKER_FLAGS = Object.freeze([
  "--disallow-code-generation-from-strings",
  // The config's own worker flag; a command-line execArgv takes the config's place.
  ...(process.allowedNodeEnvironmentFlags.has("--no-experimental-webstorage") ? ["--no-experimental-webstorage"] : []),
]);

/** The repository-relative files Vitest selects for `paths`, as `vitest list --filesOnly` reports them. */
export function vitestSelection(paths, root = REPO_ROOT) {
  const dir = mkdtempSync(join(tmpdir(), "verify-phase-list-"));
  try {
    const file = join(dir, "selection.json");
    const result = spawnSync("pnpm", ["exec", "vitest", "list", "--filesOnly", `--json=${file}`, ...paths],
      { cwd: root, env: process.env, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8", timeout: 300_000, killSignal: "SIGKILL" });
    let listed = null;
    try {
      listed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      // reported below
    }
    if (result.status !== 0 || !Array.isArray(listed)) {
      throw new Error(`REFUSING: vitest could not list the files the live paths select (exit ${result.status ?? result.signal}). ${String(result.stderr ?? "").trim().slice(-2000)}`);
    }
    const real = realpathSync(root);
    return listed.map((entry) => relative(real, realpathSync(String(entry.file))).split(sep).join("/"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Refuse unless the live paths select exactly themselves. */
export function assertExactLiveSelection(paths, select = vitestSelection) {
  const selected = [...new Set(select(paths))].sort();
  const extra = selected.filter((path) => !paths.includes(path));
  const missing = paths.filter((path) => !selected.includes(path));
  if (extra.length > 0 || missing.length > 0) {
    throw new Error(`REFUSING: the live paths do not select exactly the admitted suites, so the live run would not be bounded by admission.${
      extra.length ? ` Vitest would also run: ${extra.join(", ")}.` : ""}${missing.length ? ` Vitest would not run: ${missing.join(", ")}.` : ""
    } Rename or move the other files (docs/runbooks/local-stack.md).`);
  }
}
