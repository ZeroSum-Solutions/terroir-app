// Files of `pnpm agent:viewer`: the credentials file the agent CLI reads and the
// run record that lets `pnpm agent:viewer cleanup` remove exactly what provisioning
// created. Both live under $HOME/.cache/terroir-rebuild, outside the lock directory,
// are written once with O_EXCL and O_NOFOLLOW and mode 0600, and are never
// overwritten by another run. The run record holds ids only, never a password.
//
// The run record is written BEFORE the first Auth write, in a "pending" state that
// names the run id, the cluster and the deterministic ids it will provision. Once the
// run is provisioned, provisioning replaces it (an exclusive temporary file renamed
// over it) with the "complete" record. A record without a state is a complete record
// written before pending records existed.
//
// Each witness token (src/test/fixtures/pilot-fresh-guarded.ts) is added to the
// record's "witnesses" list, again by a rename, before that witness is written, so a
// cleanup after a kill can remove the witness user and restaurant it left. A record
// without the list predates it and names no witness.
import { randomBytes } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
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

/** Replaces this command's own run record in one rename: never a half-written record. */
export function replaceRunRecord(path, value) {
  const staged = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  writeExclusive(staged, value);
  try {
    renameSync(staged, path);
  } catch (error) {
    rmSync(staged, { force: true });
    throw error;
  }
}

/** The credentials file for the agent CLI (docs/runbooks/agent-mcp.md). */
export function credentialsFor({ email, password }) {
  return { kind: CREDENTIALS_KIND, origin: ORIGIN, email, password };
}

const RUN_ID = /^[0-9a-z]{1,12}-[0-9a-f]{12}$/;
const RECORD_KEYS = ["credentials", "email", "kind", "run"];
const STATED_KEYS = ["credentials", "email", "kind", "run", "state"];
const WITNESSED_KEYS = ["credentials", "email", "kind", "run", "state", "witnesses"];
const WITNESS_TOKEN = /^[0-9a-f]{24}$/;
const RUN_KEYS = ["authUserIds", "ids", "runId", "signupRestaurantIds", "systemIdentifier"];
const PENDING_RUN_KEYS = ["ids", "runId", "systemIdentifier"];

/** @param {unknown} value */
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/** @param {unknown} value @param {string[]} keys */
function hasExactKeys(value, keys) {
  if (!isObject(value)) return false;
  const actual = Object.keys(value).sort();
  return actual.length === keys.length && actual.every((key, i) => key === keys[i]);
}

/**
 * Reads the run record and checks its outer shape exactly, before the stack lock:
 * the known keys of its state and no other, the viewer's deterministic email for the
 * run id, and no password. A pending record names only the run id, the cluster and
 * the ids; either state may list witness tokens. The fixture checks the rest under
 * the lock (ids recomputed from the run id, the cluster, and each target in the owner
 * session). Returns the record with its state ("pending" or "complete") and its
 * witness tokens (none for a record without the list).
 */
export function readRunRecord(path) {
  let value;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`REFUSING: no viewer run is recorded at ${path}; there is nothing to clean up.`);
    throw new Error(`REFUSING: the viewer run record at ${path} is unreadable.`);
  }
  const run = value?.run;
  const state = hasExactKeys(value, RECORD_KEYS) ? "complete" : isObject(value) && value.state;
  const stated = hasExactKeys(value, STATED_KEYS) || (hasExactKeys(value, WITNESSED_KEYS) && Array.isArray(value.witnesses) &&
    value.witnesses.every((token) => typeof token === "string" && WITNESS_TOKEN.test(token)));
  const pending = state === "pending" && stated && hasExactKeys(run, PENDING_RUN_KEYS) && isObject(run.ids);
  const complete = state === "complete" && (hasExactKeys(value, RECORD_KEYS) || stated) &&
    hasExactKeys(run, RUN_KEYS) && ["authUserIds", "signupRestaurantIds", "ids"].every((key) => isObject(run[key]));
  const valid = (pending || complete) && value.kind === RUN_KIND &&
    typeof value.credentials === "string" && isAbsolute(value.credentials) &&
    typeof run.runId === "string" && RUN_ID.test(run.runId) &&
    value.email === `pilot-fresh-${run.runId}-agent@example.test` && typeof run.systemIdentifier === "string";
  if (!valid) throw new Error(`REFUSING: ${path} is not a viewer run record written by pnpm agent:viewer.`);
  return { ...value, state, witnesses: value.witnesses ?? [] };
}

/** Adds one witness token to the run record, in one rename, before that witness is written. */
export function recordWitness(path, token) {
  if (typeof token !== "string" || !WITNESS_TOKEN.test(token)) throw new Error("REFUSING: a witness token is 24 hex characters.");
  const record = readRunRecord(path);
  replaceRunRecord(path, { ...record, witnesses: [...record.witnesses, token] });
}

/** Removes the credentials file only when it is the one this run wrote; any other file stays. */
export function removeViewerFiles(record, runPath) {
  try {
    const credentials = JSON.parse(readFileSync(record.credentials, "utf8"));
    if (credentials?.kind === CREDENTIALS_KIND && credentials.email === record.email) rmSync(record.credentials, { force: true });
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  rmSync(runPath, { force: true });
}
