// Live-suite admission for `pnpm verify:phase` (docs/runbooks/local-stack.md).
//
// A live suite reaches the stack only through the shared fixture's verified
// transport. Admission fails closed: the suite must import a guarded fixture
// entry, and no forbidden marker may appear in the suite or in any local module
// it imports, followed transitively. Local means a relative or `@/` specifier,
// resolved over .ts, .tsx, .js, .mjs and index files; one that does not resolve
// is refused, and so is an import() or require() whose argument is not a plain
// string. The guarded transport modules are exempt by exact path (their own
// imports are still followed). A whole-line type-only import from a Supabase
// package carries no runtime code and is removed before the scan.

import { existsSync, readFileSync, statSync } from "node:fs";
import { posix, resolve, sep } from "node:path";

import { REPO_ROOT } from "./candidate-target.mjs";

/** The modules a live suite must import directly: the shared fixture and the agent live helper. */
export const FIXTURE_ENTRIES = Object.freeze([
  "src/test/fixtures/pilot-fresh.ts",
  "src/adapters/agents/context/live.test-helper.ts",
]);

/** The verified transport itself, and the stack identity reader it builds on; not scanned. */
export const EXEMPT_MODULES = Object.freeze([
  "src/test/fixtures/pilot-fresh.ts",
  "src/test/fixtures/pilot-fresh-guarded.ts",
  "src/test/fixtures/pilot-fresh-env.ts",
  "scripts/db/stack.mjs",
]);

const NET_MODULES = "(?:https?|http2|net|tls|dgram|undici)";
export const FORBIDDEN_MARKERS = Object.freeze([
  ["a Supabase client package", /supabase-js|@supabase\//],
  ["the service-role key", /SERVICE_ROLE/],
  ["fetch", /\bfetch\b/],
  ["undici", /\bundici\b/],
  ["a network module", new RegExp(`\\bnode:${NET_MODULES}\\b|(["'\`])${NET_MODULES}\\1`)],
  ["XMLHttpRequest", /XMLHttpRequest/],
  ["WebSocket", /WebSocket/],
]);

const TYPE_ONLY_SUPABASE =
  /^[ \t]*(?:import|export)[ \t]+type[ \t]+(?:\{[^}]*\}|\*[ \t]+as[ \t]+\w+|\w+)[ \t]+from[ \t]+(["'])@supabase\/[\w./-]+\1[ \t]*;?[ \t]*$/gm;
const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)(["'`])([^"'`\n]*)\1/gm;
const DYNAMIC = /\b(?:import|require)\s*\(\s*([^\s)])/g;
const EXTENSIONS = ["", ".ts", ".tsx", ".js", ".mjs"];

function readRepoFile(root) {
  return (path) => readFileSync(resolve(root, path), "utf8");
}

function isFile(root, path) {
  const full = resolve(root, path);
  return existsSync(full) && statSync(full).isFile();
}

/** Resolve a local specifier to a repository-relative file, or null when it does not resolve. */
export function resolveLocal(from, specifier, exists) {
  const target = specifier.startsWith("@/")
    ? posix.normalize(`src/${specifier.slice(2)}`)
    : posix.normalize(posix.join(posix.dirname(from), specifier));
  if (target === ".." || target.startsWith("../") || posix.isAbsolute(target)) return null;
  for (const ext of EXTENSIONS) if (exists(target + ext)) return target + ext;
  for (const ext of EXTENSIONS.slice(1)) if (exists(`${target}/index${ext}`)) return `${target}/index${ext}`;
  return null;
}

function scan(path, source) {
  const reasons = [];
  const runtime = source.replace(TYPE_ONLY_SUPABASE, "");
  for (const [name, pattern] of FORBIDDEN_MARKERS) if (pattern.test(runtime)) reasons.push(`${path} uses ${name}`);
  for (const [, first] of source.matchAll(DYNAMIC)) {
    if (first !== '"' && first !== "'") reasons.push(`${path} has an import() or require() of a computed specifier`);
  }
  return reasons;
}

/**
 * Walk one suite's local import graph. Returns the reasons it is refused
 * (empty when it is admitted).
 */
export function admissionProblems(suite, { read, exists }) {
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
      source = read(path);
    } catch {
      reasons.push(`${path} cannot be read`);
      continue;
    }
    if (!EXEMPT_MODULES.includes(path)) reasons.push(...scan(path, source));
    for (const [, , specifier] of source.matchAll(SPECIFIER)) {
      if (!specifier.startsWith(".") && !specifier.startsWith("@/")) {
        if (specifier.startsWith("/") || specifier.startsWith("file:")) reasons.push(`${path} imports ${specifier} by an absolute path`);
        continue;
      }
      const target = resolveLocal(path, specifier, exists);
      if (target === null) {
        reasons.push(`${path} imports ${specifier}, which does not resolve to a repository file`);
        continue;
      }
      if (path === suite && FIXTURE_ENTRIES.includes(target)) entry = true;
      queue.push(target);
    }
  }
  if (!entry) reasons.unshift(`${suite} does not import the shared fixture (${FIXTURE_ENTRIES.join(" or ")})`);
  return reasons;
}

/**
 * Refuse, before the lock, every live suite that could reach the stack other than
 * through the shared fixture's verified transport. `read` and `exists` take
 * repository-relative paths.
 */
export function assertGuardedLiveSuites(paths, read = readRepoFile(REPO_ROOT), exists = (path) => isFile(REPO_ROOT, path)) {
  for (const path of paths) {
    const reasons = admissionProblems(path.split(sep).join("/"), { read, exists });
    if (reasons.length > 0) {
      throw new Error(
        `REFUSING: ${path} is a live suite that does not send every request through the shared fixture's verified transport; it is withheld from the stack (docs/runbooks/local-stack.md). ${reasons.join("; ")}.`,
      );
    }
  }
}
