// The one place src tests start a synchronous child process.
//
// A synchronous child blocks the vitest worker's event loop, so the test timeout
// cannot fire while it runs: a child that stalls pins the worker until the CI job
// is cancelled. runBounded() always passes a timeout and SIGKILL, and turns a
// timeout, a kill or an output overflow (ENOBUFS) into a thrown Error that names
// the command, the bound or the limit, and the first lines of stderr. Otherwise
// it returns the plain spawnSync result, so status, stdout and stderr assertions
// read it as before.
//
// SIGKILL reaches the direct child only. Node closes the stdio pipes when it
// kills the child, so the call returns on time, but a grandchild (a process a
// shell script started) keeps running until it finishes on its own.
//
// The runtime guard (src/test/child-guard.ts, installed by vitest.setup.ts)
// refuses any synchronous child without a timeout; runBounded() always passes
// one, so its calls go through the guard unchanged.
// src/test/contracts/bounded-child.test.ts is a lint that keeps other src
// modules from importing the synchronous child APIs in the plain forms.
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from "node:child_process";

export type BoundedChildOptions = Omit<SpawnSyncOptionsWithStringEncoding, "encoding" | "timeout" | "killSignal">;

const STDERR_LINES = 5;
/** spawnSync's own maxBuffer when the caller passes none. */
const DEFAULT_MAX_BUFFER = 1024 * 1024;

/** Runs `command args` synchronously and fails within `timeoutMs` instead of hanging. */
export function runBounded(
  command: string,
  args: readonly string[],
  timeoutMs: number,
  options: BoundedChildOptions = {},
): SpawnSyncReturns<string> {
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new Error(`runBounded needs a positive whole number of milliseconds, got ${timeoutMs}`);
  }
  const result = spawnSync(command, args, { ...options, encoding: "utf8", timeout: timeoutMs, killSignal: "SIGKILL" });
  const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
  const timedOut = code === "ETIMEDOUT";
  if (timedOut || result.signal !== null) {
    const what = [command, ...args].join(" ");
    // Node kills a child whose output overflows maxBuffer, so ENOBUFS also arrives with a signal.
    const why = timedOut ? `did not finish within its ${timeoutMs} ms bound`
      : code === "ENOBUFS" ? `output exceeded its maxBuffer of ${options.maxBuffer ?? DEFAULT_MAX_BUFFER} bytes (ENOBUFS)`
        : `was killed by ${result.signal} (bound ${timeoutMs} ms)`;
    const stderr = (result.stderr ?? "").split("\n").filter(line => line.trim()).slice(0, STDERR_LINES);
    throw new Error(`child process ${why}: ${what}\nfirst lines of stderr:\n${stderr.length ? stderr.join("\n") : "(none)"}`);
  }
  return result;
}
