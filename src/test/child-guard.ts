// The runtime boundary for synchronous child processes in vitest.
//
// A synchronous child blocks the worker's event loop, so the test timeout cannot
// fire while it runs: a child that stalls pins the worker until the CI job is
// cancelled. vitest.setup.ts calls installChildGuard() first in every worker.
//
// Threat model: the guard stops accidental unbounded synchronous children started
// from test code in a vitest worker. It is not a sandbox against hostile code.
//
// The rules, for each spawnSync, execSync and execFileSync call:
// - Snapshot: the guard copies the caller's own enumerable options once into a
//   null-prototype object ({ __proto__: null, ...options }, so each getter is read
//   exactly once), validates that snapshot, and calls Node with the snapshot in
//   the options position. The caller's object never reaches Node, so Node runs
//   with exactly the timeout the guard checked. Because the snapshot copies only
//   own enumerable options, inherited or non-enumerable options other than timeout
//   (for example cwd on a class prototype) are dropped, as Node already ignored them.
//   Options that are missing, null, not an object, or a function are refused. A
//   timeout that is inherited (Object.prototype included), non-enumerable, or not a
//   positive whole number of milliseconds is refused.
// - Ceiling: a timeout above MAX_CHILD_TIMEOUT_MS (900,000 ms, fifteen minutes,
//   below the 25-minute CI job timeout) is refused, so a bound cannot stand in for
//   no bound; exactly the ceiling passes.
// - Kill: a timeout must end the child. A missing killSignal becomes SIGKILL; an
//   explicit killSignal other than "SIGKILL" or 9 is refused, because a child can
//   catch SIGTERM and run on.
// A refused call throws UnboundedChildProcessError before any child starts.
//
// Every route to the module (a named, namespace or dynamic import, require,
// createRequire, an escaped or computed specifier, a re-export, or a script a
// test imports) ends at the same CommonJS object, so the guard wraps that object
// and then syncs the ESM exports to it. Each function is wrapped on its own:
// Node's execSync and execFileSync call an internal spawnSync, not the export.
//
// Limits (not covered):
// - A function reference copied out of the module before installation: it is the
//   unwrapped original.
// - process.binding and internalBinding: they reach the native spawn below the module.
// - A worker_threads Worker: it loads its own copy of the child module, without the guard.
// - Native addons: they start processes without the module.
// - Descendants of the direct child (shell background jobs): SIGKILL reaches the
//   direct child only, and for execSync or shell: true that child is the shell, so
//   descendants keep running or hold its output open.
// - Children started outside vitest (plain node scripts): only vitest.setup.ts installs it.
// The guard stays for the worker's lifetime.
import { createRequire, syncBuiltinESMExports } from "node:module";

const GUARDED = ["spawnSync", "execSync", "execFileSync"] as const;
type GuardedName = (typeof GUARDED)[number];
type ChildModule = Record<GuardedName, (...args: unknown[]) => unknown>;

/** Marks a module object the guard has wrapped; shared across module copies. */
const INSTALLED = Symbol.for("terroir.test.childGuard");

export class UnboundedChildProcessError extends Error {
  override readonly name = "UnboundedChildProcessError";
}

/** The largest timeout the guard forwards: fifteen minutes, below the 25-minute CI job timeout. */
export const MAX_CHILD_TIMEOUT_MS = 900_000;

function isBound(timeout: unknown): boolean {
  return typeof timeout === "number" && Number.isInteger(timeout) && timeout > 0;
}

/**
 * The position of the options argument in each overload: (file), (file, options),
 * (file, args), (file, args, options). Only Array.isArray and a nullish check look
 * at the arguments, so no getter or Proxy trap runs here.
 */
function optionsIndex(name: GuardedName, args: readonly unknown[]): number {
  if (name === "execSync") return 1;
  const second = args[1];
  return Array.isArray(second) || second === undefined || second === null ? 2 : 1;
}

type Snapshot = { [key: PropertyKey]: unknown };

/** The forwarded options, or the reason they are refused. */
function snapshotOf(options: unknown): Snapshot | string {
  if (typeof options !== "object" || options === null) {
    return `needs an options object (got ${options === null ? "null" : typeof options})`;
  }
  const snapshot = { __proto__: null, ...options } as Snapshot;
  const timeout = snapshot.timeout;
  if (typeof timeout === "number" && timeout > MAX_CHILD_TIMEOUT_MS) {
    return `refuses timeout ${String(timeout)}: above the ceiling of ${MAX_CHILD_TIMEOUT_MS} ms (fifteen minutes)`;
  }
  if (!isBound(timeout)) {
    return "needs an own enumerable timeout that is a positive whole number of milliseconds "
      + `(got ${String(timeout)})`;
  }
  const killSignal = snapshot.killSignal;
  if (killSignal === undefined || killSignal === null) snapshot.killSignal = "SIGKILL";
  else if (killSignal !== "SIGKILL" && killSignal !== 9) {
    return `refuses killSignal ${String(killSignal)}: a timeout must end the child, and a child can catch SIGTERM `
      + "and run on, so pass SIGKILL or omit it";
  }
  return snapshot;
}

function describeCommand(name: GuardedName, args: readonly unknown[]): string {
  const file = String(args[0]);
  if (name === "execSync" || !Array.isArray(args[1])) return file;
  return [file, ...args[1].map(String)].join(" ");
}

function wrap(name: GuardedName, original: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  return function guarded(this: unknown, ...args: unknown[]): unknown {
    const index = optionsIndex(name, args);
    const snapshot = snapshotOf(args[index]);
    if (typeof snapshot === "string") {
      throw new UnboundedChildProcessError(
        `${name} ${snapshot}: ${describeCommand(name, args)}. Pass { timeout } of at most ${MAX_CHILD_TIMEOUT_MS} ms (killSignal defaults to SIGKILL) `
          + "or use runBounded().",
      );
    }
    const forwarded = args.slice();
    forwarded[index] = snapshot;
    return original.apply(this, forwarded);
  };
}

/**
 * Wraps the synchronous child APIs on the shared module object and syncs the ESM
 * exports. Returns true when it installed the guard, false when it was already on.
 */
export function installChildGuard(): boolean {
  const childModule = createRequire(import.meta.url)("node:child_process") as ChildModule
    & { [INSTALLED]?: true };
  if (childModule[INSTALLED]) return false;
  for (const name of GUARDED) childModule[name] = wrap(name, childModule[name]);
  Object.defineProperty(childModule, INSTALLED, { value: true });
  syncBuiltinESMExports();
  return true;
}
