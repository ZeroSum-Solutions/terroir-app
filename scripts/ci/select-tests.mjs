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
// Options: --event=<name> is the workflow event and --base=<sha> the commit a
// push moved main from (github.event.before), both passed in explicitly
// because candidate-env.sh clears GITHUB_*. "pull_request" scopes against the
// merge base of HEAD and origin/main and ignores --base; "push" scopes against
// --base, which must be a full non-zero commit id that is an ancestor of HEAD.
// Any other event (schedule, workflow_dispatch) or none selects every full
// list. --dry-run prints the commands. Flags must be written --name=value so
// they cannot be read as paths; --event, --base and --dry-run are consumed here.
// An unreadable base, diff or deleted-file list selects every full list.
// Scope paths are walked as tracked files only (git ls-files): CI tests the
// committed tree, so untracked files never enter a selection, and a scope git
// cannot list selects the full vitest list.
// The script writes nothing into the tree: the committed-source preflight
// needs a clean status.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, join, posix } from "node:path";
import { fileURLToPath } from "node:url";

export const MAIN_REF = "origin/main";

/**
 * Exact files whose change can affect every check's result: the workflow and
 * its template, the command wrapper and target guard, and the root files that
 * configure install, TypeScript, vitest, eslint, Next and PostCSS. Any of them
 * selects the full lists.
 */
export const SHARED_FILES = Object.freeze([
  ".github/workflows/rebuild-source.yml", "scripts/release/rebuild-ci.template.yml",
  "scripts/local/candidate-env.sh", "scripts/local/candidate-target.mjs",
  "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json",
  "vitest.config.ts", "vitest.setup.ts", "vitest.global-setup.ts",
  "eslint.config.mjs", "next.config.ts", "postcss.config.mjs", ".node-version",
]);
/**
 * The known plain root files: data and deploy files that no install, tool or
 * test configuration reads. A change to one selects the related run plus every
 * fs-reading test. Root Markdown is prose unless its name starts with a dot. Any
 * other root file (a dotfile, a dot-named .md file included, a *.config.* or rc
 * file, a root module, any new name) fails closed and selects every full list,
 * because it may change how install or a tool behaves.
 */
export const PLAIN_ROOT_FILES = Object.freeze([
  "app_spec.txt", "claude-progress.txt", "components.json", "railway.toml", "railway.worker.toml",
]);
/** Directories that select the full lists: the selector itself and its data. */
export const SHARED_PREFIXES = Object.freeze(["scripts/ci/"]);
/** Events that run every full list: the nightly schedule and the on-demand run. */
export const FULL_EVENTS = Object.freeze(["schedule", "workflow_dispatch"]);
const MODULE_PATTERN = /\.(?:ts|tsx|js|jsx|mjs|cjs|mts|cts)$/u;
const TEST_PATTERN = /\.test\.(?:ts|tsx)$/u;
/** A test that reads files with fs is invisible to vitest's import graph. */
const FS_READ_PATTERN = /node:fs|node:child_process|["']fs(?:\/promises)?["']|\breadFileSync\b|\breaddirSync\b|import\.meta\.glob/u;
/** The one helper that reads a docs/ file for the tests that import it. */
const PILOT_FIXTURE = "src/test/fixtures/pilot";
/** Quoted relative or @/ specifiers whose last segment is pilot, with an optional module extension. */
const PILOT_SPEC = /["']((?:\.{1,2}\/|@\/)(?:[^"'\n]*\/)?pilot)(?:\.[cm]?[jt]sx?)?["']/gu;

/** The same specifiers written as a template literal with no expression (no `$`). */
const PILOT_TEMPLATE_SPEC = /`((?:\.{1,2}\/|@\/)(?:[^`$\n]*\/)?pilot)(?:\.[cm]?[jt]sx?)?`/gu;

/** @param {string} file repository-relative test path @param {string} text its source */
function importsPilotFixture(file, text) {
  return [...text.matchAll(PILOT_SPEC), ...text.matchAll(PILOT_TEMPLATE_SPEC)].some(([, spec]) =>
    (spec.startsWith("@/") ? posix.join("src", spec.slice(2)) : posix.join(posix.dirname(file), spec)) === PILOT_FIXTURE);
}

/** Whitespace and comments, which may stand before a specifier: import(/* @vite-ignore *\/ `./${name}`). */
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n]*(?:\n|$))*`;
/** The callee of a call that names a module: vi.mock, vi.doMock, vi.importActual, vi.importMock (vi?. too),
 * importActual, import and require. */
const CALLEE = String.raw`(?:\bvi\s*\??\.\s*(?:mock|doMock|importActual|importMock)|(?<![\w$.])(?:importActual|import|require))\b\s*`;
/**
 * A call to one of those callees, with type arguments of any angle depth before the parenthesis. A ; ends
 * them outside braces, and parentheses and braces inside them balance one level deep (typeof import("./m"),
 * () => void, { a: string; b: number }). Deeper type arguments fall to GENERIC_CALLEE below.
 */
const CALL = CALLEE + String.raw`(?:<(?:[^;(){}]|\([^()]*\)|\{[^{}]*\})*?>)?` + GAP + String.raw`\(`;
/**
 * Every form that names a module: `from` and side-effect `import`, and each call above, with a quoted
 * string or a template literal as the specifier (the first argument).
 */
const MODULE_SPEC = new RegExp(String.raw`(?:\bfrom|(?<![\w$.])import(?=` + GAP + String.raw`["'\x60])|` + CALL + ")" + GAP
  + String.raw`(?:"([^"\n]*)"|'([^'\n]*)'|\x60([^\x60]*)\x60)`, "gu");
/** A call whose first argument is not a literal: a variable, a call or an expression. import(p) */
const NON_LITERAL_CALL = new RegExp(CALL + GAP + String.raw`(?![\s/"'\x60)]|import\s*\()`, "gu");
/** A call with no argument names no module: importActual<typeof import("./m")>() in a vi.mock factory. */
const NO_ARGUMENT_CALL = new RegExp(CALL + GAP + String.raw`\)`, "gu");
/** A callee with type arguments: when neither pattern above matches at its start, the call is unresolvable. */
const GENERIC_CALLEE = new RegExp(CALLEE + "<", "gu");
/** A literal specifier that is only the start of a concatenation: import("./" + name). */
const CONCATENATED = new RegExp(GAP + String.raw`\+`, "uy");

/**
 * The module specifiers a source text names. A specifier the scan cannot resolve (a template literal with
 * an expression, a concatenation, or a first argument that is not a literal) is left out of the list and
 * marks the text unresolvable.
 * @param {string} text @returns {{ specifiers: string[], unresolvable: boolean }}
 */
export function moduleSpecifiers(text) {
  /** @type {string[]} */
  const specifiers = [];
  const nonLiteral = [...text.matchAll(NON_LITERAL_CALL)];
  const literal = [...text.matchAll(MODULE_SPEC)];
  const starts = new Set([...nonLiteral, ...literal, ...text.matchAll(NO_ARGUMENT_CALL)].map(match => match.index));
  let unresolvable = nonLiteral.length > 0 || [...text.matchAll(GENERIC_CALLEE)].some(match => !starts.has(match.index));
  for (const match of literal) {
    const [, double, single, template] = match;
    CONCATENATED.lastIndex = (match.index ?? 0) + match[0].length;
    if ((template !== undefined && template.includes("${")) || CONCATENATED.test(text)) unresolvable = true;
    else specifiers.push(double ?? single ?? template ?? "");
  }
  return { specifiers, unresolvable };
}

const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx", "/index.ts", "/index.tsx", "/index.js"];
const isFile = (/** @type {string} */ path) => existsSync(path) && statSync(path).isFile();

/**
 * Repository files that a module imports: relative specifiers and the @/ alias, resolved like the bundler.
 * @param {string} root @param {string} file repository-relative importer @param {string} text its source
 * @returns {string[]}
 */
export function localImports(root, file, text) {
  return moduleSpecifiers(text).specifiers.flatMap(raw => {
    const spec = raw.replace(/\?.*$/u, "");
    const from = spec.startsWith("@/") ? posix.join("src", spec.slice(2))
      : spec.startsWith(".") ? posix.join(posix.dirname(file), spec) : null;
    const found = from === null ? undefined : RESOLVE_SUFFIXES.map(ext => from + ext).find(path => isFile(join(root, path)));
    return found ? [found] : [];
  });
}

/**
 * Whether a module, or any local module it imports at any depth, satisfies the check.
 * @param {string} root @param {string} file repository-relative @param {(text: string) => boolean} check
 */
export function reaches(root, file, check) {
  const seen = new Set([file]);
  const pending = [file];
  while (pending.length) {
    const next = /** @type {string} */ (pending.pop());
    if (!MODULE_PATTERN.test(next)) continue;
    const text = readFileSync(join(root, next), "utf8");
    if (check(text)) return true;
    for (const dep of localImports(root, next, text)) if (!seen.has(dep)) { seen.add(dep); pending.push(dep); }
  }
  return false;
}

/**
 * The bound on each selected check run (the full vitest list or eslint): the child
 * guard's fifteen-minute ceiling. The full list takes about three minutes in CI, and
 * the job's own limit is 25 minutes. A run that reaches it is killed and fails the step.
 */
export const CHECK_RUN_TIMEOUT_MS = 900_000;

/** Command prefixes the gated steps spawn (argv arrays, never a shell). */
export const COMMANDS = Object.freeze({
  vitest: Object.freeze(["pnpm", "exec", "vitest", "run"]),
  lint: Object.freeze(["pnpm", "exec", "eslint"]),
});

/**
 * @param {string} path repository-relative path
 * @returns {"shared" | "docs" | "root" | "module" | "other"}
 *   shared: SHARED_FILES, SHARED_PREFIXES and every root file that is neither
 *   prose nor in PLAIN_ROOT_FILES (every full list);
 *   docs: anything under docs/ and Markdown outside public/, except a root
 *   Markdown file whose name starts with a dot (that one is shared), and
 *   root: PLAIN_ROOT_FILES; both select the related run plus every test that
 *   reads files with fs, never a full list;
 *   module: a src/ module that vitest's import graph can trace
 *   (src/test/ helpers included);
 *   other: anything else a test may read with fs (SQL, CSS, JSON, public/,
 *   scripts/, fixture data under src/): the full vitest list.
 */
export function classifyFile(path) {
  const isMarkdown = path.endsWith(".md");
  if (SHARED_FILES.includes(path) || SHARED_PREFIXES.some(prefix => path.startsWith(prefix))) return "shared";
  if (!path.includes("/")) {
    if (isMarkdown && !path.startsWith(".")) return "docs";
    return PLAIN_ROOT_FILES.includes(path) ? "root" : "shared";
  }
  if (path.startsWith("docs/") || (isMarkdown && !path.startsWith("public/"))) return "docs";
  if (path.startsWith("src/")) return MODULE_PATTERN.test(path) ? "module" : "other";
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
  if (FULL_EVENTS.includes(diff.event ?? "")) return full(`event ${diff.event} runs the whole suite: run every full list`);
  if (diff.event !== "pull_request" && diff.event !== "push") {
    return full(`event ${diff.event ?? "(none)"} is not pull_request or push: run every full list`);
  }
  if (!diff.base || diff.changed === null || diff.deleted === null) return full("base, diff or deleted-file list unavailable: run every full list");
  if (diff.changed.length === 0) return full("empty diff against the base: run every full list");

  /** @type {Record<string, string[]>} */
  const categories = { shared: [], docs: [], root: [], module: [], other: [] };
  for (const file of diff.changed) categories[classifyFile(file)].push(file);
  if (categories.shared.length) return { ...full(`shared or unlisted root file changed: ${categories.shared.join(", ")}`), categories };

  const readOnly = (/** @type {string} */ file) => ["docs", "root"].includes(classifyFile(file));
  const deletedCode = diff.deleted.filter(file => !readOnly(file));
  const deletedSet = new Set(diff.deleted);
  // Prose and plain root files are never imported: a test that depends on one reads
  // it with fs, and the related selection always adds every fs-reading test. A
  // deleted or renamed file is listed in diff.changed too, so its readers run.
  // Every changed file is now docs, root, module or other, so vitest never skips.
  const prose = [...categories.docs, ...categories.root];
  const vitest = categories.other.length || deletedCode.length ? "full" : "related";
  const lintFiles = diff.changed.filter(file =>
    MODULE_PATTERN.test(file) && !deletedSet.has(file) && (lintScope === null || inScope(file, lintScope)));
  return {
    base: diff.base,
    reason: vitest === "full" ? "files a test may read with fs changed: run the full vitest list"
      : prose.length ? `prose or root files changed (${prose.join(", ")}): run the related tests and every test that reads files with fs`
        : "scoped to the changed files",
    vitest, lint: lintFiles.length ? "changed" : "skip", lintFiles, categories,
  };
}

/** @param {string[]} args @param {string} cwd */
function gitRun(args, cwd) {
  // A git query answers in seconds; a timeout is a failed read (null), which selects every full list.
  const result = spawnSync("git", ["-c", "core.quotepath=false", ...args],
    { cwd, encoding: "utf8", shell: false, timeout: 60_000, killSignal: "SIGKILL" });
  return result.error || result.status !== 0 ? null : result.stdout;
}
/** One value per line (rev-parse, merge-base). */
const gitLines = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
  gitRun(args, cwd)?.split("\n").map(line => line.trim()).filter(Boolean) ?? null;
/** NUL-separated paths: no quoting, no trimming, any byte but NUL is part of the name. */
const gitPaths = (/** @type {string[]} */ args, /** @type {string} */ cwd) =>
  gitRun(args, cwd)?.split("\0").filter(Boolean) ?? null;

const COMMIT_ID = /^[0-9a-f]{40}$/u;

/**
 * Reads the diff of HEAD against its base: the merge base with main for a pull
 * request, the pushed-from commit for a push. Any other event reads nothing.
 * @param {string} cwd @param {string | null} event
 * @param {{ lines: typeof gitLines, paths: typeof gitPaths }} [git]
 * @param {string | null} [before] push only: github.event.before
 * @returns {Diff}
 */
export function readDiff(cwd, event, git = { lines: gitLines, paths: gitPaths }, before = null) {
  const none = { event, base: null, changed: null, deleted: null };
  if (event !== "pull_request" && event !== "push") return none;
  // A push base must be a full commit id, not all zeros (a created branch), that
  // names a commit and is an ancestor of HEAD, so this diff and vitest's own
  // `--changed` diff (base...HEAD) cover the same pushed range.
  if (event === "push" && (!before || !COMMIT_ID.test(before) || /^0+$/u.test(before))) return none;
  const head = git.lines(["rev-parse", "HEAD"], cwd)?.[0] ?? null;
  const base = event === "push"
    ? git.lines(["rev-parse", "--verify", "--quiet", `${before}^{commit}`], cwd)?.[0] ?? null
    : git.lines(["merge-base", MAIN_REF, "HEAD"], cwd)?.[0] ?? null;
  if (!head || !base || !COMMIT_ID.test(base)) return none;
  if (event === "push" && (base !== before || git.lines(["merge-base", "--is-ancestor", base, "HEAD"], cwd) === null)) return none;
  const range = `${base}...${head}`;
  const changed = git.paths(["diff", "-z", "--name-only", "--no-renames", range], cwd);
  const deleted = git.paths(["diff", "-z", "--name-only", "--no-renames", "--diff-filter=D", range], cwd);
  if (changed === null || deleted === null) return none;
  return { event, base, changed, deleted };
}

/**
 * Tracked test files under a scope path (a file counts itself) that exist in the worktree, or null when git
 * cannot list them. CI tests committed files only, so an untracked file (another test's scratch file) is never
 * selected, and a file listed by git but gone from the worktree is never read.
 * @param {string} root @param {string} path
 */
function testFilesUnder(root, path) {
  const tracked = gitPaths(["--literal-pathspecs", "ls-files", "-z", "--", path], root);
  if (tracked === null) return null;
  return tracked.filter(file => TEST_PATTERN.test(file) && !file.includes("node_modules/") && existsSync(join(root, file)));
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
/** @returns {string[] | null} null when git cannot list a scope path */
export function fsReadingTests(root = ".", /** @type {readonly string[]} */ scopePaths = []) {
  const listed = scopePaths.map(path => testFilesUnder(root, path));
  if (listed.some(files => files === null)) return null;
  return [...new Set(listed.flat())].sort()
    .filter(file => {
      const text = readFileSync(join(root, file), "utf8");
      // An unresolvable specifier (a template with an expression, a concatenation, a variable) may name
      // any module, a docs reader included, and vitest's graph cannot follow it either: such a test
      // always runs (more tests, never fewer).
      return FS_READ_PATTERN.test(text) || importsPilotFixture(file, text) || moduleSpecifiers(text).unresolvable;
    });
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
  const fsListed = fsReadingTests(root, scope);
  // An unlistable scope fails closed, as an unusable diff does: the full list.
  if (fsListed === null) return [[...COMMANDS.vitest, ...withLive]];
  const fsTests = fsListed.filter(file => !liveFiles.has(file));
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
  const before = take("--base=");
  const dryRun = rest.includes("--dry-run");
  const args = rest.filter(arg => !arg.startsWith("--event=") && !arg.startsWith("--base=") && arg !== "--dry-run");
  const scope = args.filter(arg => !arg.startsWith("-"));

  if (action === "require") {
    const missing = missingPaths(scope, cwd);
    for (const path of missing) console.error(`select-tests: required path is missing: ${path}`);
    return missing.length || !scope.length ? 1 : 0;
  }
  if (action === "plan") {
    console.log(JSON.stringify(selectChecks(readDiff(cwd, event, undefined, before), scope.length ? scope : null), null, 2));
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
  const plan = selectChecks(readDiff(cwd, event, undefined, before), gate === "lint" ? scope : null);
  const commands = commandsFor(gate, plan, args, cwd);
  // plan.reason describes the vitest choice; the lint line states its own reason.
  const reason = gate === "vitest" || plan.lint === "full" ? plan.reason
    : plan.lint === "changed" ? "lint the changed modules in the lint scope" : "no changed module in the lint scope";
  console.log(`select-tests: ${gate}: ${commands.length ? "run" : "skip"} (${reason})`);
  for (const command of commands) {
    console.log(`select-tests: ${command.join(" ")}`);
    if (dryRun) continue;
    const result = spawnSync(command[0], command.slice(1),
      { cwd, stdio: "inherit", shell: false, timeout: CHECK_RUN_TIMEOUT_MS, killSignal: "SIGKILL" });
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
