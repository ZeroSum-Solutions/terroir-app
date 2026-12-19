import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCS_READING_ROOTS, classifyFile, commandsFor, fsReadingTests, readDiff, selectChecks } from "./select-tests.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..");
const script = join(here, "select-tests.mjs");
const base = "b".repeat(40);
const lintScope = ["src/components/terroir-ui", "src/app/pilot", "src/lib/pilot", "scripts/release/rebuild-preflight.mjs"];
const pilotArgs = ["src/app/pilot", "src/lib/pilot", "src/components/terroir-ui", "--maxWorkers=2"];
const pr = (/** @type {string[]} */ changed, deleted = /** @type {string[]} */ ([]), scope = lintScope) =>
  selectChecks({ event: "pull_request", base, changed, deleted }, scope);

/** A throwaway repository whose origin/main is its first commit, with a feature branch checked out. */
function makeRepo(/** @type {Record<string, string>} */ onMain, /** @type {Record<string, string>} */ onBranch, remove = /** @type {string[]} */ ([])) {
  const dir = mkdtempSync(join(tmpdir(), "select-tests-"));
  const git = (/** @type {string[]} */ ...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" });
  const write = (/** @type {Record<string, string>} */ files) => {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
  };
  git("init", "-q", "-b", "main");
  write({ "README.md": "x\n", ...onMain });
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("checkout", "-q", "-b", "feature");
  write(onBranch);
  for (const path of remove) git("rm", "-q", path);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "change");
  return dir;
}
const cli = (/** @type {string[]} */ args, /** @type {string} */ cwd, entry = script) =>
  spawnSync("node", [entry, ...args], { cwd, encoding: "utf8" });

test("a change under no docs/ path skips vitest and lint, and there is no build gate to skip", () => {
  const plan = pr(["README.md", "CONTRIBUTING.md"]);
  assert.equal(plan.vitest, "skip");
  assert.equal(plan.lint, "skip");
  assert.equal(plan.reason, "docs-only change");
  assert.deepEqual(commandsFor("vitest", plan, pilotArgs), []);
  assert.deepEqual(commandsFor("lint", plan, lintScope), []);
});

test("a change to any docs/ file runs vitest over exactly the docs-reading roots and skips lint", () => {
  assert.deepEqual([...DOCS_READING_ROOTS], ["src/lib/api-route-inventory"]);
  for (const file of ["docs/runbooks/local-stack.md", "docs/api-route-inventory.json",
    "docs/plans/2026-07-20-terroir-completion-spec.md", "docs/DESIGN-notes.md", "docs/new/file.txt"]) {
    for (const changed of [[file], [file, "README.md"]]) {
      const plan = pr(changed);
      assert.equal(classifyFile(file), "docs", file);
      assert.equal(plan.vitest, "docs", file);
      assert.equal(plan.lint, "skip", file);
      assert.deepEqual(commandsFor("vitest", plan, pilotArgs),
        [["pnpm", "exec", "vitest", "run", ...DOCS_READING_ROOTS, "--maxWorkers=2"]], file);
      assert.deepEqual(commandsFor("lint", plan, lintScope), [], file);
    }
  }
  // A deleted docs file is still a docs change, not a deleted module.
  assert.equal(selectChecks({ event: "pull_request", base, changed: ["docs/a.json"], deleted: ["docs/a.json"] }, lintScope).vitest, "docs");
});

test("a docs change next to source modules keeps the related run and adds the docs-reading roots", () => {
  const plan = pr(["docs/api-route-inventory.json", "src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "related");
  assert.deepEqual(plan.lintFiles, ["src/components/terroir-ui/stepper.tsx"]);
  const commands = commandsFor("vitest", plan, pilotArgs, repoRoot);
  assert.deepEqual(commands[0], ["pnpm", "exec", "vitest", "run", `--changed=${base}`, "--passWithNoTests", ...pilotArgs]);
  assert.deepEqual(commands.at(-1), ["pnpm", "exec", "vitest", "run", ...DOCS_READING_ROOTS, "--maxWorkers=2"]);
  const noDocs = pr(["src/components/terroir-ui/stepper.tsx"]);
  assert.equal(noDocs.docsRoots, false);
  assert.ok(!commandsFor("vitest", noDocs, pilotArgs, repoRoot).some(command => command.includes(DOCS_READING_ROOTS[0])));
  // The inventory tests read files with fs and sit under a docs-reading root: they run once, not twice.
  const inventoryScope = ["src/lib/api-route-inventory", "src/components/terroir-ui"];
  const both = commandsFor("vitest", pr(["docs/a.md", "src/lib/api-route-inventory/x.ts"], [], inventoryScope), [...inventoryScope], repoRoot);
  const listed = both.filter(command => command.some(arg => arg.startsWith("src/lib/api-route-inventory/")));
  assert.deepEqual(listed, [], "no explicit fs-reading run repeats the inventory tests");
  assert.equal(both.filter(command => command.includes("src/lib/api-route-inventory")).length, 2, "the related run (scope arg) and the docs-roots run");
  // Anything a test may read with fs next to docs still selects the full list.
  assert.equal(pr(["docs/a.md", "supabase/migrations/0170_x.sql"]).vitest, "full");
});

test("one pilot component runs its related tests and lints that file with the same flags after --", () => {
  const plan = pr(["src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "related");
  const [related] = commandsFor("vitest", plan, pilotArgs, repoRoot);
  assert.deepEqual(related, ["pnpm", "exec", "vitest", "run", `--changed=${base}`, "--passWithNoTests", ...pilotArgs]);
  assert.deepEqual(commandsFor("lint", plan, [...lintScope, "--max-warnings=0"]),
    [["pnpm", "exec", "eslint", "--max-warnings=0", "--", "src/components/terroir-ui/stepper.tsx"]]);
  assert.deepEqual(commandsFor("lint", pr(["package.json"]), [...lintScope, "--max-warnings=0"]),
    [["pnpm", "exec", "eslint", ...lintScope, "--max-warnings=0"]]);
});

test("a layout-only change still runs the tests that read layout.tsx with fs", () => {
  const plan = pr(["src/app/layout.tsx"]);
  assert.equal(plan.vitest, "related");
  const commands = commandsFor("vitest", plan, pilotArgs, repoRoot);
  assert.equal(commands.length, 2);
  assert.ok(commands[0].includes(`--changed=${base}`));
  const explicit = commands[1];
  assert.ok(!explicit.includes("--changed=" + base) && !explicit.includes("--passWithNoTests"));
  assert.ok(explicit.includes("src/lib/pilot/route-policy.test.ts"));
  assert.ok(explicit.includes("src/lib/pilot/route-policy-proxy.test.ts"));
  assert.ok(explicit.includes("--maxWorkers=2"));
});

test("the fs scan finds tests that read files and ignores the rest", () => {
  const dir = makeRepo({
    "src/a/reads.test.ts": 'import { readFileSync } from "node:fs";\n',
    "src/a/globs.test.tsx": "const m = import.meta.glob('./x/*.tsx');\n",
    "src/a/spawns.test.ts": 'import { execFileSync } from "node:child_process";\n',
    "src/a/pure.test.ts": 'import { x } from "./x";\n',
    "src/a/helper.ts": 'import { readFileSync } from "node:fs";\n',
  }, {});
  try {
    assert.deepEqual(fsReadingTests(dir, ["src/a"]), ["src/a/globs.test.tsx", "src/a/reads.test.ts", "src/a/spawns.test.ts"]);
    assert.deepEqual(fsReadingTests(dir, ["src/a/pure.test.ts", "src/missing"]), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a shared root selects every full list", () => {
  for (const file of ["package.json", "pnpm-lock.yaml", "tsconfig.json", "vitest.config.ts", "next.config.ts",
    "eslint.config.mjs", "vitest.global-setup.ts", "components.json", "railway.toml", "config/eslint-rules.mjs",
    "src/test/contracts/playwright-safety.test.ts", "src/test/contracts/brand-new.test.ts",
    ".github/workflows/rebuild-source.yml", "scripts/ci/select-tests.mjs"]) {
    const plan = pr(["src/components/terroir-ui/stepper.tsx", file]);
    assert.equal(classifyFile(file), "shared", file);
    assert.equal(plan.vitest, "full", file);
    assert.equal(plan.lint, "full", file);
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [["pnpm", "exec", "vitest", "run", ...pilotArgs]]);
    assert.deepEqual(commandsFor("lint", plan, lintScope), [["pnpm", "exec", "eslint", ...lintScope]]);
  }
  assert.equal(classifyFile("README.md"), "docs");
});

test("a migration file runs the full vitest list because tests read SQL with fs", () => {
  const plan = pr(["supabase/migrations/0170_agent_proposals.sql"]);
  assert.equal(classifyFile("supabase/migrations/0170_agent_proposals.sql"), "other");
  assert.equal(plan.vitest, "full");
  assert.equal(plan.lint, "skip");
});

test("an empty diff, an unreadable base or diff, or a failed deleted-file query runs every full list", () => {
  for (const diff of [
    { event: "pull_request", base, changed: [], deleted: [] },
    { event: "pull_request", base: null, changed: null, deleted: null },
    { event: "pull_request", base, changed: null, deleted: [] },
    { event: "pull_request", base, changed: ["docs/a.md"], deleted: null },
  ]) {
    const plan = selectChecks(diff, lintScope);
    assert.equal(plan.vitest, "full");
    assert.equal(plan.lint, "full");
  }
});

test("any event but pull_request runs every full list, whatever the history says", () => {
  for (const event of ["push", "merge_group", "workflow_dispatch", "", null]) {
    const plan = selectChecks({ event, base, changed: ["docs/only.md"], deleted: [] }, lintScope);
    assert.equal(plan.vitest, "full", String(event));
    assert.equal(plan.lint, "full", String(event));
  }
  const failing = () => { throw new Error("git must not be read for a push"); };
  assert.equal(readDiff(".", "push", { lines: failing, paths: failing }).changed, null);
  assert.equal(readDiff(".", null, { lines: failing, paths: failing }).changed, null);
});

test("files a test may read without importing select the full vitest list", () => {
  for (const file of ["src/app/pilot/service/pilot-flow.module.css", "src/app/lit-rack-fonts.css",
    "public/terroir-v3/NOTICE.md", "scripts/local/next-ten/auth_http_wire_vectors.json", "src/app/icon.svg"]) {
    assert.equal(classifyFile(file), "other", file);
    assert.equal(pr([file]).vitest, "full", file);
  }
});

test("deleting a module selects the full vitest list and is not linted", () => {
  const plan = pr(["src/app/pilot/old.ts", "src/app/pilot/new.ts"], ["src/app/pilot/old.ts"]);
  assert.equal(plan.vitest, "full");
  assert.deepEqual(plan.lintFiles, ["src/app/pilot/new.ts"]);
});

test("changed files outside the admitted lint scope are not linted", () => {
  const plan = pr(["src/domains/cellar/value.ts"]);
  assert.equal(plan.vitest, "related");
  assert.equal(plan.lint, "skip");
  assert.equal(selectChecks({ event: "pull_request", base, changed: ["src/domains/cellar/value.ts"], deleted: [] }).lint, "changed");
});

test("real git: non-ASCII and spaced paths arrive unquoted and classify correctly", () => {
  const names = ["src/app/pilot/Café.tsx", "src/app/pilot/with space.tsx", "src/app/pilot/it's \"q\".ts", "docs/naïve note.md"];
  const dir = makeRepo({ "src/app/pilot/gone.ts": "export {};\n" },
    Object.fromEntries(names.map(name => [name, "export {};\n"])), ["src/app/pilot/gone.ts"]);
  try {
    const diff = readDiff(dir, "pull_request");
    assert.deepEqual([...(diff.changed ?? [])].sort(), [...names, "src/app/pilot/gone.ts"].sort());
    assert.deepEqual(diff.deleted, ["src/app/pilot/gone.ts"]);
    const plan = selectChecks(diff, lintScope);
    assert.deepEqual([...plan.lintFiles].sort(), names.filter(name => name.endsWith(".tsx") || name.endsWith(".ts")).sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the base is the merge base with main; any failed git query gives an unusable diff", () => {
  /** @param {Record<string, string[] | null>} answers */
  const fake = answers => ({
    lines: (/** @type {string[]} */ args) => answers[args.join(" ")] ?? null,
    paths: (/** @type {string[]} */ args) => answers[args.join(" ")] ?? null,
  });
  const head = "c".repeat(40);
  const range = `${base}...${head}`;
  const ok = {
    "rev-parse HEAD": [head], "merge-base origin/main HEAD": [base],
    [`diff -z --name-only --no-renames ${range}`]: ["src/app/pilot/a.ts", "src/app/pilot/b.ts"],
    [`diff -z --name-only --no-renames --diff-filter=D ${range}`]: ["src/app/pilot/b.ts"],
  };
  assert.deepEqual(readDiff(".", "pull_request", fake(ok)),
    { event: "pull_request", base, changed: ["src/app/pilot/a.ts", "src/app/pilot/b.ts"], deleted: ["src/app/pilot/b.ts"] });
  for (const dropped of Object.keys(ok)) {
    const { [dropped]: _gone, ...rest } = ok;
    assert.equal(readDiff(".", "pull_request", fake(rest)).changed, null, dropped);
    assert.equal(selectChecks(readDiff(".", "pull_request", fake(rest)), lintScope).vitest, "full", dropped);
  }
});

test("the CLI runs through a symlinked checkout instead of silently exiting 0", () => {
  const dir = mkdtempSync(join(tmpdir(), "select-tests-link-"));
  try {
    symlinkSync(here, join(dir, "linked-ci"));
    const result = cli(["plan", "--event=push"], dir, join(dir, "linked-ci", "select-tests.mjs"));
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).vitest, "full");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI dispatch: scoped PR, push, missing event and missing scope path", () => {
  const dir = makeRepo({
    "src/app/pilot/a.test.ts": "export {};\n", "src/app/layout.tsx": "export {};\n",
    "src/lib/pilot/route-policy.test.ts": 'import { readFileSync } from "node:fs";\n',
  }, { "src/app/layout.tsx": "export const changed = 1;\n" });
  try {
    const scoped = cli(["run", "vitest", "--event=pull_request", "--dry-run", "src/app/pilot", "src/lib/pilot", "--maxWorkers=2"], dir);
    assert.equal(scoped.status, 0, scoped.stderr);
    assert.match(scoped.stdout, /--changed=[0-9a-f]{40} --passWithNoTests src\/app\/pilot src\/lib\/pilot --maxWorkers=2/u);
    assert.match(scoped.stdout, /vitest run src\/lib\/pilot\/route-policy\.test\.ts --maxWorkers=2/u);
    for (const args of [["--event=push"], []]) {
      const full = cli(["run", "vitest", ...args, "--dry-run", "src/app/pilot", "--maxWorkers=2"], dir);
      assert.equal(full.status, 0, full.stderr);
      assert.match(full.stdout, /vitest run src\/app\/pilot --maxWorkers=2\n$/u);
      assert.doesNotMatch(full.stdout, /--changed/u);
    }
    const lint = cli(["run", "lint", "--event=pull_request", "--dry-run", "src/app", "--max-warnings=0"], dir);
    assert.match(lint.stdout, /eslint --max-warnings=0 -- src\/app\/layout\.tsx\n$/u);
    assert.match(lint.stdout, /^select-tests: lint: run \(lint the changed modules in the lint scope\)$/mu);
    const missing = cli(["run", "lint", "--event=pull_request", "--dry-run", "src/app", "src/app/renamed.test.ts"], dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /scope path does not exist: src\/app\/renamed\.test\.ts/u);
    assert.equal(cli(["run", "vitest", "--event=pull_request", "--dry-run", "src/gone"], dir).status, 1);
    assert.equal(cli(["nonsense"], dir).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the lint log line names the lint reason, not the vitest reason", () => {
  const dir = makeRepo({ "src/lib/api-route-inventory/a.test.ts": "export {};\n" }, { "docs/a.md": "changed\n" });
  try {
    const lint = cli(["run", "lint", "--event=pull_request", "--dry-run", "src/lib/api-route-inventory"], dir);
    assert.equal(lint.status, 0, lint.stderr);
    assert.equal(lint.stdout, "select-tests: lint: skip (no changed module in the lint scope)\n");
    const vitest = cli(["run", "vitest", "--event=pull_request", "--dry-run", "src/lib/api-route-inventory"], dir);
    assert.match(vitest.stdout, /^select-tests: vitest: run \(docs change: run the docs-reading roots only\)$/mu);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("require fails when a named suite is missing", () => {
  const dir = makeRepo({ "src/test/contracts/kept.test.ts": "export {};\n" }, {});
  try {
    assert.equal(cli(["require", "src/test/contracts/kept.test.ts"], dir).status, 0);
    const missing = cli(["require", "src/test/contracts/kept.test.ts", "src/test/contracts/renamed.test.ts"], dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /required path is missing: src\/test\/contracts\/renamed\.test\.ts/u);
    assert.equal(cli(["require"], dir).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

/**
 * Files that mention "docs/" without reading it: file -> the exact substrings that are
 * exempt, each with a one-line reason. Only these substrings are removed before the
 * "docs/" check; any other "docs/" in the same file still fails the guard.
 */
const NOT_READS = new Map([
  ["src/adapters/pilot/agent/credentials-file.ts", [
    // An error message names the runbook; the file never opens it.
    "Create the local agent viewer first (docs/runbooks/agent-mcp.md).",
  ]],
  ["src/lib/wine-intelligence/xwines-profile.ts", [
    // A comment cites the spike plan behind the join rates; the module reads no file.
    "docs/plans/2026-08-25-spike-04-corpus-join-rates.md",
  ]],
  ["src/test/fixtures/pilot-fresh-guarded.ts", [
    // A comment cites the runbook that states the guard's limits; the fixture reads no file.
    "docs/runbooks/local-stack.md",
  ]],
  ["src/test/fixtures/pilot-fresh.ts", [
    // A comment cites the checkpoint outputs folder for the grant finding; the fixture reads no file.
    "docs/plans/2026-09-08-session-checkpoint/outputs/",
  ]],
]);
const TEST_FILE = /\.test\.(?:ts|tsx|mjs)$/u;

const IMPORT_SPEC = /(?:\bfrom|\bimport|\brequire|\bmock|\bimportActual|\bdoMock)\s*\(?\s*["']((?:\.{1,2}\/|@\/)[^"']+)["']/gu;

/**
 * Drift guard over raw text; comments count. Test files under the given roots, and the
 * modules they import (relative, "@/" alias, side-effect and dynamic imports, followed
 * transitively), that contain "docs/" anywhere fail and are named. Exemptions are exact
 * substrings in NOT_READS; nothing else is removed. It cannot see a path built from
 * pieces (for example "do" + "cs/"), a file reached through a package import, or a
 * script a test spawns.
 */
function docsMentions(/** @type {string} */ root, /** @type {readonly string[]} */ roots, notReads = NOT_READS) {
  /** @type {string[]} */
  const queue = roots.filter(entry => existsSync(join(root, entry)))
    .flatMap(entry => readdirSync(join(root, entry), { recursive: true, encoding: "utf8" })
      .map(name => `${entry.replace(/\/+$/u, "")}/${name}`)
      .filter(file => TEST_FILE.test(file) && !file.includes("node_modules/")));
  const seen = new Set();
  const hits = [];
  while (queue.length) {
    const file = /** @type {string} */ (queue.pop());
    if (seen.has(file)) continue;
    seen.add(file);
    const raw = readFileSync(join(root, file), "utf8");
    const exempt = (notReads.get(file) ?? []).reduce((text, substring) => text.split(substring).join(""), raw);
    if (exempt.includes("docs/")) hits.push(file);
    // Imports are read from the raw text: a commented-out import is followed too, which only widens the scan.
    for (const match of raw.matchAll(IMPORT_SPEC)) {
      const spec = match[1];
      const target = spec.startsWith("@/") ? normalize(`src/${spec.slice(2)}`) : normalize(join(dirname(file), spec));
      const found = ["", ".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.tsx"].map(ext => target + ext)
        .find(candidate => /\.[a-z]+$/u.test(candidate) && existsSync(join(root, candidate)) && statSync(join(root, candidate)).isFile());
      if (found) queue.push(found);
    }
  }
  return hits.sort();
}

test("drift guard: no test outside DOCS_READING_ROOTS, or module it imports, mentions docs/ (comments count)", async () => {
  const { load } = await import("js-yaml");
  const workflow = load(readFileSync(join(repoRoot, ".github/workflows/rebuild-source.yml"), "utf8"));
  const step = workflow.jobs.source.steps.find((/** @type {{ name: string }} */ item) => item.name === "Affected pilot application and domain source tests");
  const roots = step.run.trim().split(/\s+/u).filter((/** @type {string} */ token) => token.startsWith("src/"));
  for (const docsRoot of DOCS_READING_ROOTS) assert.ok(roots.includes(docsRoot), `${docsRoot} is a selected vitest root`);
  assert.ok(docsMentions(repoRoot, DOCS_READING_ROOTS).length > 0, "the guard sees the inventory tests read docs/");
  const others = roots.filter((/** @type {string} */ root) => !DOCS_READING_ROOTS.includes(root));
  const drifted = docsMentions(repoRoot, others);
  assert.deepEqual(drifted, [], `these files mention docs/ outside DOCS_READING_ROOTS: ${drifted.join(", ")}. ` +
    "A real read: add its root to DOCS_READING_ROOTS. A plain citation: add the exact substring to NOT_READS with a reason.");
});

/** Synthetic trees for the drift guard; each top-level folder is one case. */
const DRIFT_FIXTURES = Object.freeze({
  // No "docs/" anywhere: slash-star lookalikes in a comment and a glob string are harmless.
  "src/clean/ok.test.ts": '// Routes under /api/* are skipped.\nimport { value } from "./helper";\nexport const t = "src/lib/*.ts"; /** ok */\n',
  "src/clean/helper.ts": "export const value = 1;\n",
  // Comments count: a line comment, a block comment and an imported module's comment all fail.
  "src/comment/line.test.ts": "// reads docs/x.md in prose only\nexport {};\n",
  "src/comment/block.test.ts": "/* docs/y.md */\nexport {};\n",
  "src/comment/imports.test.ts": 'import { value } from "./helper";\n',
  "src/comment/helper.ts": "export const value = 1; // see docs/z.md\n",
  // A commented-out import is still followed: that only widens the scan.
  "src/commented/off.test.ts": '// import { doc } from "./zz-off";\nexport {};\n',
  "src/commented/zz-off.ts": 'export const doc = "docs/x.md";\n',
  // Round-2 BLOCK probe: a regex literal after return holds a slash-star, then a docs/ read follows.
  "src/regex/probe.test.ts": 'export function f(s) { return /^\\/*/.test(s); }\nimport { join } from "node:path";\n' +
    'export const p = join(process.cwd(), "docs/x.md");\n/** Loads once. */\nexport const once = p;\n',
  // Reads through join(), an imported module, globs and slashes.
  "src/direct/reads.test.ts": 'import { join } from "node:path";\nexport const p = join(process.cwd(), "docs/x.md");\n',
  "src/indirect/reads.test.ts": 'import { doc } from "./load";\n',
  "src/indirect/load.ts": 'export const doc = "docs/x.md";\n',
  "src/glob/line.test.ts": '// Routes under /api/* are skipped.\nimport { join } from "node:path";\nexport const p = join(process.cwd(), "docs/x.md");\n/** Loads once. */\nexport const once = p;\n',
  "src/glob/string.test.ts": 'export const a = "src/lib/auth/*.ts";\nexport const b = ["docs/x.md"];\nexport const c = "**/";\n',
  "src/glob/glob.test.ts": 'import { globSync } from "node:fs";\nexport const files = globSync("docs/**/*.md");\n',
  "src/glob/slashes.test.ts": 'export const p = "a //" + readFileSync("docs/x.md");\n',
  // Side-effect, "@/" alias and dynamic imports are followed.
  "src/side/effect.test.ts": 'import "./zz-load";\n',
  "src/side/zz-load.ts": 'export const doc = "docs/x.md";\n',
  "src/alias/reads.test.ts": 'import { doc } from "@/lib/zz-alias-helper";\n',
  "src/lib/zz-alias-helper.ts": 'export const doc = "docs/x.md";\n',
  "src/dynamic/reads.test.ts": 'export const load = () => import("./zz-dynamic");\n',
  "src/dynamic/zz-dynamic.ts": 'export const doc = "docs/x.md";\n',
  // Exemptions: the exact substring in NOT_READS passes; anything else in that file does not.
  "src/adapters/pilot/agent/credentials-file.ts": 'throw new Error(`Create the local agent viewer first (docs/runbooks/agent-mcp.md).`);\n',
  "src/exempt/more.test.ts": 'import "../adapters/pilot/agent/credentials-file";\n',
  // The same substring in a file without an entry is not exempt.
  "src/elsewhere/copy.test.ts": 'throw new Error(`Create the local agent viewer first (docs/runbooks/agent-mcp.md).`);\n',
});

test("drift guard fixtures: a comment that mentions docs/ fails the guard and names the file", () => {
  const dir = makeRepo(DRIFT_FIXTURES, {});
  try {
    assert.deepEqual(docsMentions(dir, ["src/clean"]), []);
    assert.deepEqual(docsMentions(dir, ["src/comment"]), ["src/comment/block.test.ts", "src/comment/helper.ts", "src/comment/line.test.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/commented"]), ["src/commented/zz-off.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("drift guard fixtures: a regex literal after return holding a slash-star cannot hide a docs/ read", () => {
  const dir = makeRepo(DRIFT_FIXTURES, {});
  try {
    assert.deepEqual(docsMentions(dir, ["src/regex"]), ["src/regex/probe.test.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("drift guard fixtures: join(), glob, side-effect, alias, dynamic and imported reads all fail and name the file", () => {
  const dir = makeRepo(DRIFT_FIXTURES, {});
  try {
    assert.deepEqual(docsMentions(dir, ["src/direct"]), ["src/direct/reads.test.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/indirect"]), ["src/indirect/load.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/glob"]),
      ["src/glob/glob.test.ts", "src/glob/line.test.ts", "src/glob/slashes.test.ts", "src/glob/string.test.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/side"]), ["src/side/zz-load.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/alias"]), ["src/lib/zz-alias-helper.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/dynamic"]), ["src/dynamic/zz-dynamic.ts"]);
    assert.deepEqual(docsMentions(dir, ["src/clean", "src/direct", "src/indirect"]), ["src/direct/reads.test.ts", "src/indirect/load.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("drift guard fixtures: an exemption is an exact substring in one file; any other docs/ text there still fails", () => {
  const dir = makeRepo(DRIFT_FIXTURES, {});
  const exempt = join(dir, "src/adapters/pilot/agent/credentials-file.ts");
  try {
    assert.deepEqual(docsMentions(dir, ["src/exempt"]), []);
    assert.deepEqual(docsMentions(dir, ["src/elsewhere"]), ["src/elsewhere/copy.test.ts"]);
    writeFileSync(exempt, `${DRIFT_FIXTURES["src/adapters/pilot/agent/credentials-file.ts"]}export const p = "docs/x.md";\n`);
    assert.deepEqual(docsMentions(dir, ["src/exempt"]), ["src/adapters/pilot/agent/credentials-file.ts"]);
    writeFileSync(exempt, `${DRIFT_FIXTURES["src/adapters/pilot/agent/credentials-file.ts"]}// see docs/runbooks/other.md\n`);
    assert.deepEqual(docsMentions(dir, ["src/exempt"]), ["src/adapters/pilot/agent/credentials-file.ts"]);
    // A near miss of the exact substring is not exempt.
    writeFileSync(exempt, "throw new Error(`Create the local agent viewer (docs/runbooks/agent-mcp.md).`);\n");
    assert.deepEqual(docsMentions(dir, ["src/exempt"]), ["src/adapters/pilot/agent/credentials-file.ts"]);
    // Every NOT_READS entry is a non-empty substring that holds "docs/", so an entry cannot exempt anything wider.
    for (const [file, substrings] of NOT_READS) {
      assert.ok(substrings.length > 0, file);
      for (const substring of substrings) assert.ok(substring.includes("docs/"), `${file}: ${substring}`);
      for (const substring of substrings) {
        assert.ok(readFileSync(join(repoRoot, file), "utf8").includes(substring), `${file} still holds ${substring}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
