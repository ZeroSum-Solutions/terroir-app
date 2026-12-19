#!/usr/bin/env node
// Path-scoped source CI. Decides which of two gated checks (vitest, lint) a
// change needs, then runs or skips them. Everything else stays a plain
// workflow step and always runs (the production build included: Tailwind v4
// scans docs/ and *.md for class names, so no file is safe to skip it for).
//
//   select-tests.mjs plan --event=E [lint scope paths]
//   select-tests.mjs run vitest --event=E <scope paths> [--flag=value ...]
//   select-tests.mjs run lint   --event=E <scope paths> [--flag=value ...]
//   select-tests.mjs require <paths>     fail when any named path is missing
//
// Options: --event=<name> is the workflow event, passed in explicitly because
// candidate-env.sh clears GITHUB_*. Only "pull_request" may scope; any other
// value or none selects every full list. --dry-run prints the commands.
// Flags must be written --name=value so they cannot be read as paths.
// The base is the merge base of HEAD and origin/main (full-history checkout).
// An unreadable base, diff or deleted-file list selects every full list.
// The script writes nothing into the tree: the committed-source preflight
// needs a clean status.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN_REF = "origin/main";

/** Exact files whose change can affect every check. Any of them selects the full lists. */
export const SHARED_FILES = Object.freeze([
  "scripts/release/rebuild-ci.template.yml",
  "scripts/local/candidate-env.sh", "scripts/local/candidate-target.mjs",
]);
/**
 * Directories that select the full lists. Every root-level file that is not
 * Markdown is shared too (package.json, lockfile, tsconfig, eslint, vitest and
 * next config, anything those import from the root).
 */
export const SHARED_PREFIXES = Object.freeze([".github/", "config/", "src/test/", "scripts/ci/"]);
const MODULE_PATTERN = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/u;
const TEST_PATTERN = /\.test\.(?:ts|tsx)$/u;
/** A test that reads files with fs is invisible to vitest's import graph. */
const FS_READ_PATTERN = /node:fs|node:child_process|["']fs(?:\/promises)?["']|\breadFileSync\b|\breaddirSync\b|import\.meta\.glob/u;

/** Command prefixes the gated steps spawn (argv arrays, never a shell). */
export const COMMANDS = Object.freeze({
  vitest: Object.freeze(["pnpm", "exec", "vitest", "run"]),
  lint: Object.freeze(["pnpm", "exec", "eslint"]),
});

/**
 * @param {string} path repository-relative path
 * @returns {"shared" | "docs" | "module" | "other"}
 *   shared: config, test roots and CI; docs: anything under docs/ and Markdown
 *   outside public/ (any such change selects the full vitest list);
 *   module: a src/ module that vitest's import graph can trace;
 *   other: anything a test may read with fs (SQL, CSS, JSON, public/, scripts/).
 */
export function classifyFile(path) {
  const isMarkdown = path.endsWith(".md");
  if (!path.includes("/")) return isMarkdown ? "docs" : "shared";
  if (SHARED_FILES.includes(path) || SHARED_PREFIXES.some(prefix => path.startsWith(prefix))) return "shared";
  if (path.startsWith("src/")) return MODULE_PATTERN.test(path) ? "module" : "other";
  if (path.startsWith("docs/")) return "docs";
  if (isMarkdown && !path.startsWith("public/")) return "docs";
  return "other";
}

/** @param {string} file @param {readonly string[]} scope */
export function inScope(file, scope) {
  return scope.some(entry => {
    const base = entry.replace(/\/+$/u, "");
    return file === base || file.startsWith(`${base}/`);
  });
}

/**
 * @typedef {{ event: string | null, base: string | null, changed: string[] | null, deleted: string[] | null }} Diff
 * @param {Diff} diff
 * @param {readonly string[] | null} [lintScope] null: every changed module is a candidate
 */
export function selectChecks(diff, lintScope = null) {
  const full = (/** @type {string} */ reason) => ({
    base: diff.base, reason, vitest: "full", lint: "full", lintFiles: /** @type {string[]} */ ([]), categories: {},
  });
  if (diff.event !== "pull_request") return full(`event ${diff.event ?? "(none)"} is not pull_request: run every full list`);
  if (!diff.base || diff.changed === null || diff.deleted === null) return full("base, diff or deleted-file list unavailable: run every full list");
  if (diff.changed.length === 0) return full("empty diff against the base: run every full list");

  /** @type {Record<string, string[]>} */
  const categories = { shared: [], docs: [], module: [], other: [] };
  for (const file of diff.changed) categories[classifyFile(file)].push(file);
  if (categories.shared.length) return { ...full(`shared root changed: ${categories.shared.join(", ")}`), categories };

  const deletedCode = diff.deleted.filter(file => classifyFile(file) !== "docs");
  const deletedSet = new Set(diff.deleted);
  // Prose may be read by a test with fs, and a deleted or renamed file is listed in
  // diff.changed too, so every prose change selects the full vitest list.
  const vitest = categories.docs.length || categories.other.length || deletedCode.length ? "full"
    : categories.module.length ? "related" : "skip";
  const lintFiles = diff.changed.filter(file =>
    MODULE_PATTERN.test(file) && !deletedSet.has(file) && (lintScope === null || inScope(file, lintScope)));
  return {
    base: diff.base,
    reason: vitest === "skip" ? "no vitest-relevant change"
      : categories.docs.length ? `prose changed: run the full vitest list (${categories.docs.join(", ")})`
        : vitest === "full" ? "files a test may read with fs changed: run the full vitest list" : "scoped to the changed files",
    vitest, lint: lintFiles.length ? "changed" : "skip", lintFiles, categories,
  };
}

/** @param {string[]} args @param {string} cwd */
function gitRun(args, cwd) {
  const result = spawnSync("git", ["-c", "core.quotepath=false", ...args], { cwd, encoding: "utf8", shell: false });
  return result.error || result.status !== 0 ? null : result.stdout;
}
/** One value per line (rev-parse, merge-base). */
const gitLines = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
  gitRun(args, cwd)?.split("\n").map(line => line.trim()).filter(Boolean) ?? null;
/** NUL-separated paths: no quoting, no trimming, any byte but NUL is part of the name. */
const gitPaths = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
  gitRun(args, cwd)?.split("\0").filter(Boolean) ?? null;

/**
 * Reads the diff of HEAD against its merge base with main.
 * @param {string} cwd @param {string | null} event
 * @param {{ lines: typeof gitLines, paths: typeof gitPaths }} [git]
 * @returns {Diff}
 */
export function readDiff(cwd, event, git = { lines: gitLines, paths: gitPaths }) {
  const none = { event, base: null, changed: null, deleted: null };
  if (event !== "pull_request") return none;
  const head = git.lines(["rev-parse", "HEAD"], cwd)?.[0] ?? null;
  const base = git.lines(["merge-base", MAIN_REF, "HEAD"], cwd)?.[0] ?? null;
  if (!head || !base || !/^[0-9a-f]{40}$/u.test(base)) return none;
  const range = `${base}...${head}`;
  const changed = git.paths(["diff", "-z", "--name-only", "--no-renames", range], cwd);
  const deleted = git.paths(["diff", "-z", "--name-only", "--no-renames", "--diff-filter=D", range], cwd);
  if (changed === null || deleted === null) return none;
  return { event, base, changed, deleted };
}

/** @param {string} root @param {string} path test files under a scope path (a file counts itself) */
function testFilesUnder(root, path) {
  const absolute = join(root, path);
  if (!existsSync(absolute)) return [];
  if (!statSync(absolute).isDirectory()) return TEST_PATTERN.test(path) ? [path] : [];
  return readdirSync(absolute, { recursive: true, encoding: "utf8" })
    .map(entry => `${path.replace(/\/+$/u, "")}/${entry}`)
    .filter(file => TEST_PATTERN.test(file) && !file.includes("node_modules/"));
}

/** Repository-relative list of the mandatory live-database suites that CI excludes. */
export const LIVE_DB_LIST = "scripts/ci/live-db-suites.txt";

/** @param {string} root @returns {string[]} one path per line; blank lines and # comments skipped */
export function liveDbSuites(root = ".") {
  const file = join(root, LIVE_DB_LIST);
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").map(line => line.trim()).filter(line => line && !line.startsWith("#"));
}

/** Test files in the scope that read files with fs, so --changed cannot see what they depend on. */
export function fsReadingTests(root = ".", /** @type {readonly string[]} */ scopePaths = []) {
  return [...new Set(scopePaths.flatMap(path => testFilesUnder(root, path)))].sort()
    .filter(file => FS_READ_PATTERN.test(readFileSync(join(root, file), "utf8")));
}

/**
 * @param {"vitest" | "lint"} gate
 * @param {ReturnType<typeof selectChecks>} plan
 * @param {string[]} args workflow arguments: scope paths and --name=value flags
 * @param {string} [root] tree to scan for fs-reading tests
 * @returns {string[][]} argv list to spawn in order; empty to skip
 */
export function commandsFor(gate, plan, args, root = ".") {
  const scope = args.filter(arg => !arg.startsWith("-"));
  if (gate === "lint") {
    const flags = args.filter(arg => arg.startsWith("-"));
    if (plan.lint === "full") return [[...COMMANDS.lint, ...args]];
    return plan.lint === "changed" ? [[...COMMANDS.lint, ...flags, "--", ...plan.lintFiles]] : [];
  }
  // The mandatory live-database suites cannot run in CI (no database): every vitest command excludes them.
  const live = liveDbSuites(root).map(file => `--exclude=${file}`);
  const flags = [...args.filter(arg => arg.startsWith("-")), ...live];
  const withLive = [...args, ...live];
  if (plan.vitest === "full") return [[...COMMANDS.vitest, ...withLive]];
  if (plan.vitest !== "related") return [];
  // vitest's own graph: tests under the scope paths that import a changed file.
  // --passWithNoTests only covers this run, where an empty selection is normal.
  const commands = [[...COMMANDS.vitest, `--changed=${plan.base}`, "--passWithNoTests", ...withLive]];
  // Tests that read source files with fs always run: the graph cannot see them.
  const liveFiles = new Set(liveDbSuites(root));
  const fsTests = fsReadingTests(root, scope).filter(file => !liveFiles.has(file));
  if (fsTests.length) commands.push([...COMMANDS.vitest, ...fsTests, ...flags]);
  return commands;
}

/** @param {string[]} paths @param {string} root @returns {string[]} the paths that do not exist */
export function missingPaths(paths, root = ".") {
  return paths.filter(path => !existsSync(join(root, path)));
}

/** @param {string[]} argv */
export function main(argv, cwd = process.cwd()) {
  const [action, ...rest] = argv;
  const gate = action === "run" ? rest.shift() : undefined;
  const take = (/** @type {string} */ prefix) => rest.filter(arg => arg.startsWith(prefix)).map(arg => arg.slice(prefix.length)).at(-1) ?? null;
  const event = take("--event=");
  const dryRun = rest.includes("--dry-run");
  const args = rest.filter(arg => !arg.startsWith("--event=") && arg !== "--dry-run");
  const scope = args.filter(arg => !arg.startsWith("-"));

  if (action === "require") {
    const missing = missingPaths(scope, cwd);
    for (const path of missing) console.error(`select-tests: required path is missing: ${path}`);
    return missing.length || !scope.length ? 1 : 0;
  }
  if (action === "plan") {
    console.log(JSON.stringify(selectChecks(readDiff(cwd, event), scope.length ? scope : null), null, 2));
    return 0;
  }
  if (action !== "run" || (gate !== "vitest" && gate !== "lint")) {
    console.error("usage: select-tests.mjs plan | run <vitest|lint> | require <paths>  (--event=<name>)");
    return 2;
  }
  // A scope path that no longer exists would silently narrow the run: fail instead.
  const missing = missingPaths(scope, cwd);
  if (missing.length) {
    for (const path of missing) console.error(`select-tests: scope path does not exist: ${path}`);
    return 1;
  }
  const plan = selectChecks(readDiff(cwd, event), gate === "lint" ? scope : null);
  const commands = commandsFor(gate, plan, args, cwd);
  // plan.reason describes the vitest choice; the lint line states its own reason.
  const reason = gate === "vitest" || plan.lint === "full" ? plan.reason
    : plan.lint === "changed" ? "lint the changed modules in the lint scope" : "no changed module in the lint scope";
  console.log(`select-tests: ${gate}: ${commands.length ? "run" : "skip"} (${reason})`);
  for (const command of commands) {
    console.log(`select-tests: ${command.join(" ")}`);
    if (dryRun) continue;
    const result = spawnSync(command[0], command.slice(1), { cwd, stdio: "inherit", shell: false });
    if (result.error) {
      console.error(`select-tests: ${result.error.message}`);
      return 1;
    }
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

const real = (/** @type {string} */ path) => {
  try { return realpathSync(path); } catch { return null; }
};
const entry = process.argv[1];
const selfPath = real(fileURLToPath(import.meta.url));
if (entry && real(entry) === selfPath) {
  process.exitCode = main(process.argv.slice(2));
} else if (entry && basename(entry) === "select-tests.mjs") {
  // Invoked as this script but the paths disagree: never skip the gates quietly.
  console.error(`select-tests: ${entry} does not resolve to ${selfPath}; refusing to exit 0 without running`);
  process.exitCode = 1;
}
