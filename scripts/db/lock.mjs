// Host-wide lock for work on the one local candidate stack.
//
// Every worktree on this machine shares one Supabase project id, so two runs
// of db:bootstrap, db:types or verify:phase would share (and corrupt) one
// database. The lock lives under $HOME, outside any worktree, and is taken with
// an atomic mkdir.
//
// A held lock is NEVER taken over, even when its owner pid looks dead: two
// reclaimers could both read the same dead pid and delete each other's fresh
// lock. A refused run prints the owner and the one command that clears the lock
// by hand. The lock is released on normal exit, on a thrown error (finally) and
// on SIGINT or SIGTERM while the event loop is free. Only SIGKILL, a crash or a
// power loss leaves it behind.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const LOCK_NAME = "db.lock";

/** @param {string} home */
export function lockDirFor(home) {
  if (!home || !home.startsWith("/")) throw new Error("REFUSING: HOME must be an absolute path for the stack lock.");
  return resolve(home, ".cache/terroir-rebuild", LOCK_NAME);
}

/** @param {number} pid */
export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** The owner record, or null when it is missing, unparsable or has no integer pid. */
function readOwner(dir) {
  try {
    const owner = JSON.parse(readFileSync(join(dir, "owner.json"), "utf8"));
    return owner && Number.isInteger(owner.pid) && owner.pid > 0 ? owner : null;
  } catch {
    return null;
  }
}

function refusal(dir, alive) {
  const owner = readOwner(dir);
  const clear = `rm -rf '${dir}'`;
  if (!owner) {
    return new Error(`REFUSING: the stack lock at ${dir} has no readable owner record. If no db:bootstrap, db:types or verify:phase is running, clear it with: ${clear}`);
  }
  const state = alive(owner.pid) ? "is running" : "is not running";
  return new Error(
    `REFUSING: the local stack is locked by pid ${owner.pid} (${owner.command}) from ${owner.worktree} since ${owner.startedAt}; that pid ${state}. `
    + `Wait for it, or if it is gone clear the lock with: ${clear}`,
  );
}

/**
 * Takes the lock or throws. Returns a release function.
 * @param {{ home?: string, command: string, worktree: string, pid?: number, alive?: (pid: number) => boolean, signals?: boolean }} options
 */
export function acquireStackLock({
  home = process.env.HOME ?? "", command, worktree, pid = process.pid, alive = pidAlive, signals = true,
}) {
  const dir = lockDirFor(home);
  mkdirSync(resolve(dir, ".."), { recursive: true, mode: 0o700 });
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    throw refusal(dir, alive);
  }
  // Publish the owner record atomically: write beside it, then rename.
  const owner = { pid, command, worktree, startedAt: new Date().toISOString() };
  const staged = join(dir, `owner.${pid}.tmp`);
  try {
    writeFileSync(staged, `${JSON.stringify(owner)}\n`, { mode: 0o600 });
    renameSync(staged, join(dir, "owner.json"));
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  const handlers = [];
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    for (const [signal, handler] of handlers) process.removeListener(signal, handler);
    const current = readOwner(dir);
    if (current && current.pid === pid) rmSync(dir, { recursive: true, force: true });
  };
  if (signals) {
    for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) {
      const handler = () => {
        release();
        process.exit(code);
      };
      handlers.push([signal, handler]);
      process.on(signal, handler);
    }
  }
  return release;
}
