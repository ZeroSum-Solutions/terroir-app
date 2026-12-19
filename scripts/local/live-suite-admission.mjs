// Live-suite admission for `pnpm verify:phase` (docs/runbooks/local-stack.md).
//
// A live suite reaches the stack only through the shared fixture's verified
// transport. Admission fails closed: the suite must import a guarded fixture
// entry, and the suite and the local modules it imports through import and
// re-export declarations, import() and import-equals, followed transitively,
// must pass the scan in ./live-suite-scan.mjs (parsed, JavaScript escapes
// decoded, packages and globals on allowlists). Only those four forms are
// followed. A JSX pragma comment (@jsx, @jsxFrag, @jsxImportSource,
// @jsxRuntime) makes the JSX transform load a module no import names, so `@jsx`
// in any case, anywhere in the text of a walked code file, exempt ones included, is
// refused. A test environment comment (@vitest-environment, @jest-environment) is
// refused there too unless it names a built-in environment, and an environment
// options comment always is: a name that is not built in makes Vitest load a
// package or a module under the repository root that no import names. Local means a relative or `@/`
// specifier. It is resolved the way Vite could resolve it, and these cases,
// where Vite could read it differently, are refused: a specifier with a query
// or hash, one that leaves the repository, one that matches no file or more
// than one (twin.ts beside twin.mjs, a file beside a directory index), a
// directory with a package.json, a file reached through a symbolic link, and a
// file the scan cannot read as code. A raw-text marker scan runs
// first, over comments included. The guarded transport, the stack and lock
// helpers, the target check and the verification record are exempt by exact
// path; their local imports are still followed. A scanned module may not import
// the stack or lock helpers, which reach the stack outside the shared fixture:
// stack.mjs runs any SQL as postgres, and lock.mjs takes and releases the
// host-wide stack lock. A type-only import of either is admitted, because it is
// erased at run time and loads nothing.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { posix, resolve, sep } from "node:path";

import { REPO_ROOT } from "./candidate-target.mjs";
import { SCANNED_EXTENSIONS, scanModule } from "./live-suite-scan.mjs";

/** The modules a live suite must import directly: the shared fixture and the agent live helper. */
export const FIXTURE_ENTRIES = Object.freeze([
  "src/test/fixtures/pilot-fresh.ts",
  "src/adapters/agents/context/live.test-helper.ts",
]);

/**
 * Not scanned: the verified transport (the fixture entry, its guarded clients and its
 * environment reader), the stack and lock helpers, the target check and the
 * verification record, which read the environment and the process by design.
 */
export const EXEMPT_MODULES = Object.freeze([
  "src/test/fixtures/pilot-fresh.ts",
  "src/test/fixtures/pilot-fresh-guarded.ts",
  "src/test/fixtures/pilot-fresh-env.ts",
  "scripts/db/stack.mjs",
  "scripts/db/lock.mjs",
  "scripts/local/candidate-target.mjs",
  "scripts/local/live-verification.mjs",
]);

/**
 * The stack and lock helpers, which reach the stack outside the shared fixture: in
 * stack.mjs, `psql()` and `sqlValue()` run any SQL as postgres in the database container,
 * past the marker, the cluster check and the undo journal; lock.mjs takes and releases the
 * host-wide stack lock. Only an exempt module may import them; a scanned one is refused by
 * the resolved path. A type-only import is admitted: it is erased at run time.
 */
export const STACK_HELPERS = Object.freeze(["scripts/db/stack.mjs", "scripts/db/lock.mjs"]);

const NET_MODULES = "(?:https?|http2|net|tls|dgram|undici)";
export const FORBIDDEN_MARKERS = Object.freeze([
  ["a Supabase client package", /supabase-js|@supabase\//],
  ["the service-role key", /SERVICE_ROLE|service_?role/i],
  ["fetch", /\bfetch\b/],
  ["undici", /\bundici\b/],
  ["a network module", new RegExp(`\\bnode:${NET_MODULES}\\b|(["'\`])${NET_MODULES}\\1`)],
  ["XMLHttpRequest", /XMLHttpRequest/],
  ["WebSocket", /WebSocket/],
]);

/**
 * A JSX pragma. TypeScript reads `@jsx`, `@jsxFrag`, `@jsxImportSource` and `@jsxRuntime` in
 * block comments with the name in any case; esbuild and Oxc read them in block and line comments,
 * case-sensitively. This matches `@jsx` in any case anywhere in the raw text, which covers each.
 */
export const JSX_PRAGMA = /@jsx/i;

/** The environments Vitest 4 ships: any other name loads a package or a repository module. */
export const BUILT_IN_ENVIRONMENTS = Object.freeze(["node", "jsdom", "happy-dom", "edge-runtime"]);

/**
 * A test environment comment. Vitest reads `@(?:vitest|jest)-environment\s+([\w-]+)\b` and
 * `@(?:vitest|jest)-environment-options\s+(.+)` in the raw text of a test file, the first match
 * of each, case-sensitively (node_modules/vitest/dist/chunks/cli-api.B0Pz1_R7.js:100-101 in
 * 4.1.12); a name that is not built in is loaded as `vitest-environment-<name>` or as `<name>`
 * under the root (init.k9zZ9sLh.js:53,71). This matches either tag in any case, anywhere in the
 * raw text, and every occurrence is checked, which covers each match Vitest could take.
 */
const ENVIRONMENT_TAG = /@(?:vitest|jest)-environment(-options)?/gi;
const BUILT_IN_TAIL = new RegExp(`^[ \\t]+(?:${BUILT_IN_ENVIRONMENTS.join("|")})[ \\t]*(?:\\*/)?[ \\t]*$`);

/**
 * Refuse each environment comment unless the rest of its line is a built-in name with at least one
 * space or tab before it, then any spaces and tabs, at most one end of a block comment, and any
 * spaces and tabs again (BUILT_IN_TAIL); refuse every options comment, whose JSON Vitest
 * hands to jsdom or happy-dom as constructor options (index.DC7d2Pf8.js:338-375, 434-445), which
 * can turn on script evaluation and loading: happy-dom's `settings.enableJavaScriptEvaluation`,
 * jsdom's `html` with `runScripts`.
 */
export function environmentProblems(path, source) {
  const reasons = [];
  for (const match of source.matchAll(ENVIRONMENT_TAG)) {
    if (match[1]) {
      reasons.push(`${path} sets test environment options, which can make the environment load code the walk does not read`);
      continue;
    }
    const tail = source.slice(match.index + match[0].length).split(/[\r\n\u2028\u2029]/, 1)[0];
    if (BUILT_IN_TAIL.test(tail)) continue;
    // Quote only the name: the first run of non-space characters, without a closing `*/`.
    const [, word, after] = /^\s*(\S*)([\s\S]*)$/.exec(tail);
    const name = word.replace(/\*\/$/, "") || '""';
    const more = after.trim().replace(/^\*\/\s*/, "") ? " followed by more text on the line" : "";
    // A built-in name refused only for the characters around it, such as a no-break space, a form
    // feed or no space at all, would pass with plain spaces: say that, not that it loads a module.
    if (BUILT_IN_TAIL.test(` ${tail.replace(/\s+/g, " ")}`)) {
      reasons.push(`${path} names test environment ${name}, but only spaces and tabs may surround a built-in name, with at least one before it`);
      continue;
    }
    reasons.push(`${path} names test environment ${name}${more}, which loads a module the walk does not read`);
  }
  return reasons;
}

const TYPE_ONLY_SUPABASE =
  /^[ \t]*(?:import|export)[ \t]+type[ \t]+(?:\{[^}]*\}|\*[ \t]+as[ \t]+\w+|\w+)[ \t]+from[ \t]+(["'])@supabase\/[\w./-]+\1[ \t]*;?[ \t]*$/gm;

/** Every extension Vite tries, in any order: a second match is an ambiguity, not a preference. */
export const VITE_EXTENSIONS = Object.freeze([".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json", ".cjs", ".cts"]);

/** The repository on disk, seen through repository-relative paths. */
export function diskRepository(root = REPO_ROOT) {
  const full = (path) => resolve(root, path);
  return {
    read: (path) => readFileSync(full(path), "utf8"),
    exists: (path) => existsSync(full(path)) && statSync(full(path)).isFile(),
    // Vite reads a module from its real path; a link would make imports resolve elsewhere.
    linked: (path) => realpathSync(full(path)) !== resolve(realpathSync(root), path),
  };
}

/**
 * Resolve a local specifier to the one repository file Vite could load for it.
 * Returns `{ path }` or `{ problem }`.
 */
export function resolveLocal(from, specifier, exists) {
  if (/[?#]/.test(specifier)) return { problem: "carries a query or a hash" };
  const target = specifier.startsWith("@/")
    ? posix.normalize(`src/${specifier.slice(2)}`)
    : posix.normalize(posix.join(posix.dirname(from), specifier));
  if (target === ".." || target.startsWith("../") || posix.isAbsolute(target)) return { problem: "leaves the repository" };
  if (exists(target)) return { path: target };
  if (exists(`${target}/package.json`)) return { problem: "is a directory with a package.json" };
  const found = [...VITE_EXTENSIONS.map((ext) => target + ext), ...VITE_EXTENSIONS.map((ext) => `${target}/index${ext}`)].filter(exists);
  if (found.length === 0) return { problem: "does not resolve to a repository file" };
  if (found.length > 1) return { problem: `resolves to more than one file (${found.join(", ")})` };
  return { path: found[0] };
}

function rawMarkers(path, source) {
  const runtime = source.replace(TYPE_ONLY_SUPABASE, "");
  return FORBIDDEN_MARKERS.filter(([, pattern]) => pattern.test(runtime)).map(([name]) => `${path} uses ${name}`);
}

/** Walk one suite's local import graph. Returns the reasons it is refused (empty when admitted). */
export function admissionProblems(suite, { read, exists, linked = () => false }) {
  const reasons = [];
  const seen = new Set();
  const queue = [suite];
  let entry = false;
  while (queue.length > 0) {
    const path = queue.shift();
    if (seen.has(path)) continue;
    seen.add(path);
    let source;
    try {
      if (linked(path)) {
        reasons.push(`${path} is reached through a symbolic link`);
        continue;
      }
      source = read(path);
    } catch {
      reasons.push(`${path} cannot be read`);
      continue;
    }
    if (path.endsWith(".json")) continue; // data, no code
    if (!SCANNED_EXTENSIONS.some((ext) => path.endsWith(ext))) {
      reasons.push(`${path} is not a module the scan can read`);
      continue;
    }
    // A pragma or an environment name loads a module that no import names, so the walk could not follow it:
    // refused in every walked code file.
    if (JSX_PRAGMA.test(source)) reasons.push(`${path} uses a JSX pragma (@jsx), which loads a module the walk does not read`);
    reasons.push(...environmentProblems(path, source));
    const scanned = scanModule(path, source);
    if (!EXEMPT_MODULES.includes(path)) reasons.push(...rawMarkers(path, source), ...scanned.reasons.map((reason) => `${path} ${reason}`));
    for (const specifier of scanned.specifiers) {
      const resolved = resolveLocal(path, specifier, exists);
      if (resolved.problem) {
        reasons.push(`${path} imports ${specifier}, which ${resolved.problem}`);
        continue;
      }
      if (STACK_HELPERS.includes(resolved.path) && !EXEMPT_MODULES.includes(path)) {
        reasons.push(`${path} imports ${resolved.path} directly, which reaches the stack outside the shared fixture`);
      }
      if (path === suite && FIXTURE_ENTRIES.includes(resolved.path)) entry = true;
      queue.push(resolved.path);
    }
  }
  if (!entry) reasons.unshift(`${suite} does not import the shared fixture (${FIXTURE_ENTRIES.join(" or ")})`);
  return reasons;
}

/**
 * Refuse, before the lock, each live suite that admission refuses: one whose walk (the
 * local modules reached through import and re-export declarations, import() and
 * import-equals) fails the scans, or that carries a JSX pragma, a test environment comment
 * that names anything but a built-in environment, or an environment options comment. This covers the forms the
 * walk reads, not every way a suite could reach the stack (docs/runbooks/local-stack.md,
 * "Limits of admission"). `read`, `exists` and `linked` take repository-relative paths.
 */
export function assertGuardedLiveSuites(paths, read, exists, linked) {
  const repo = read ? { read, exists, linked } : diskRepository();
  for (const path of paths) {
    const reasons = [...new Set(admissionProblems(path.split(sep).join("/"), repo))];
    if (reasons.length > 0) {
      throw new Error(
        `REFUSING: ${path} is a live suite that does not send every request through the shared fixture's verified transport; it is withheld from the stack (docs/runbooks/local-stack.md). ${reasons.join("; ")}.`,
      );
    }
  }
}
