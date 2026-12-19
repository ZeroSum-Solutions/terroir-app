// The runtime boundary for synchronous child processes in vitest.
//
// A synchronous child blocks the worker's event loop, so the test timeout cannot
// fire while it runs: a child that stalls pins the worker until the CI job is
// cancelled. vitest.setup.ts calls installChildGuard() first in every worker.
// From then on spawnSync, execSync and execFileSync throw
// UnboundedChildProcessError, before any child starts, unless the call's options
// carry a timeout that is a positive whole number of milliseconds. A bounded
// call passes through to Node unchanged.
//
// Every route to the module (a named, namespace or dynamic import, require,
// createRequire, an escaped or computed specifier, a re-export, or a script a
// test imports) ends at the same CommonJS object, so the guard wraps that object
// and then syncs the ESM exports to it. Each function is wrapped on its own:
// Node's execSync and execFileSync call an internal spawnSync, not the export.
//
// Limits: a function reference copied out of the module before installation, and
// process.binding, are not seen. The guard stays for the worker's lifetime.
import { createRequire, syncBuiltinESMExports } from "node:module";

const GUARDED = ["spawnSync", "execSync", "execFileSync"] as const;
type GuardedName = (typeof GUARDED)[number];
type ChildModule = Record<GuardedName, (...args: unknown[]) => unknown>;

/** Marks a module object the guard has wrapped; shared across module copies. */
const INSTALLED = Symbol.for("terroir.test.childGuard");

export class UnboundedChildProcessError extends Error {
  override readonly name = "UnboundedChildProcessError";
}

function isBound(timeout: unknown): boolean {
  return typeof timeout === "number" && Number.isInteger(timeout) && timeout > 0;
}

/** The options argument of each overload: (file), (file, options), (file, args), (file, args, options). */
function optionsOf(name: GuardedName, args: readonly unknown[]): unknown {
  if (name === "execSync") return args[1];
  const second = args[1];
  return Array.isArray(second) || second === undefined || second === null ? args[2] : second;
}

function describeCommand(name: GuardedName, args: readonly unknown[]): string {
  const file = String(args[0]);
  if (name === "execSync" || !Array.isArray(args[1])) return file;
  return [file, ...args[1].map(String)].join(" ");
}

function wrap(name: GuardedName, original: (...args: unknown[]) => unknown): (...args: unknown[]) => unknown {
  return function guarded(this: unknown, ...args: unknown[]): unknown {
    const options = optionsOf(name, args);
    const timeout = typeof options === "object" && options !== null
      ? (options as { timeout?: unknown }).timeout
      : undefined;
    if (!isBound(timeout)) {
      throw new UnboundedChildProcessError(
        `${name} needs a timeout that is a positive whole number of milliseconds (got ${String(timeout)}): `
          + `${describeCommand(name, args)}. Pass { timeout, killSignal: "SIGKILL" } or use runBounded().`,
      );
    }
    return original.apply(this, args);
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
