// Files of `pnpm agent:viewer`: the credentials file the agent CLI reads and the
// run record that lets `pnpm agent:viewer cleanup` remove exactly what provisioning
// created. Both live under $HOME/.cache/terroir-rebuild, outside the lock directory,
// are written once with O_EXCL and O_NOFOLLOW and mode 0600, and are never
// overwritten. The run record holds ids only, never a password.
import { closeSync, constants, lstatSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";

export const CREDENTIALS_KIND = "terroir-agent-viewer";
export const RUN_KIND = "terroir-agent-viewer-run";
const ORIGIN = "http://127.0.0.1:3140";

/** @param {string} home */
export function viewerPaths(home) {
  if (!home || !isAbsolute(home)) throw new Error("REFUSING: HOME must be an absolute path for the agent viewer files.");
  const base = resolve(home, ".cache/terroir-rebuild");
  return { credentials: resolve(base, "agent-viewer.json"), run: resolve(base, "agent-viewer.run.json") };
}

function exists(path) {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

/** Provisioning never replaces an existing viewer or an unfinished run. */
export function assertCanProvision({ credentials, run }) {
  if (exists(run)) {
    throw new Error(`REFUSING: an earlier viewer run is recorded at ${run}. Remove it first with: pnpm agent:viewer cleanup`);
  }
  if (exists(credentials)) {
    throw new Error(`REFUSING: ${credentials} already exists. Move it away (or run pnpm agent:viewer cleanup for a viewer this command made) before provisioning another.`);
  }
}

/** Writes JSON to a new file only: no overwrite, no symlink, mode 0600. */
export function writeExclusive(path, value) {
  if (!isAbsolute(path) || !isAbsolute(dirname(path))) throw new Error("REFUSING: viewer files need absolute paths.");
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  } finally {
    closeSync(fd);
  }
}

/** The credentials file for the agent CLI (docs/runbooks/agent-mcp.md). */
export function credentialsFor({ email, password }) {
  return { kind: CREDENTIALS_KIND, origin: ORIGIN, email, password };
}

/** Reads and validates the run record; refuses anything this command did not write. */
export function readRunRecord(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`REFUSING: no viewer run is recorded at ${path}; there is nothing to clean up.`);
    throw new Error(`REFUSING: the viewer run record at ${path} is unreadable.`);
  }
  if (value?.kind !== RUN_KIND || typeof value.credentials !== "string" || !isAbsolute(value.credentials) ||
      typeof value.email !== "string" || !value.run || typeof value.run.runId !== "string" ||
      typeof value.run.authUserIds !== "object" || typeof value.run.ids !== "object" || "password" in value) {
    throw new Error(`REFUSING: ${path} is not a viewer run record written by pnpm agent:viewer.`);
  }
  return value;
}

/** Removes the credentials file only when it is the one this run wrote. */
export function removeViewerFiles(record, runPath) {
  try {
    const credentials = JSON.parse(readFileSync(record.credentials, "utf8"));
    if (credentials?.kind === CREDENTIALS_KIND && credentials.email === record.email) rmSync(record.credentials, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  rmSync(runPath, { force: true });
}
