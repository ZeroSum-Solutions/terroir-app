import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyFile, commandsFor, fsReadingTests, liveDbSuites, readDiff, selectChecks } from "./select-tests.mjs";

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

// Every vitest command carries one --exclude per mandatory live-database suite (scripts/ci/live-db-suites.txt).
const liveExcludes = liveDbSuites(repoRoot).map(file => `--exclude=${file}`);
const fullCommand = ["pnpm", "exec", "vitest", "run", ...pilotArgs, ...liveExcludes];

test("a prose file added, modified, deleted or renamed out of docs/ selects the full vitest list", () => {
  for (const file of ["docs/runbooks/local-stack.md", "docs/api-route-inventory.json", "docs/new/file.txt"]) {
    assert.equal(classifyFile(file), "docs", file);
    const plan = pr([file]);
    assert.equal(plan.vitest, "full", file);
    assert.equal(plan.lint, "skip", file);
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [fullCommand], file);
    assert.deepEqual(commandsFor("lint", plan, lintScope), [], file);
  }
  // Deleted: the path stays in the changed list as well as the deleted list.
  assert.equal(pr(["docs/old.md"], ["docs/old.md"]).vitest, "full");
});

test("real git: an added, modified, deleted and renamed-out prose file each reach the selector and select the full list", () => {
  const onMain = { "docs/keep.md": "a\n", "docs/gone.md": "b\n", "docs/moved.md": "c\n", "src/a/m.ts": "export {};\n" };
  const cases = {
    added: [{ "docs/added.md": "x\n" }, []],
    modified: [{ "docs/keep.md": "changed\n" }, []],
    deleted: [{}, ["docs/gone.md"]],
    renamed: [{ "src/a/moved.md": "c\n" }, ["docs/moved.md"]],
  };
  for (const [name, [onBranch, remove]] of Object.entries(cases)) {
    const dir = makeRepo(onMain, onBranch, remove);
    try {
      const diff = readDiff(dir, "pull_request");
      const plan = selectChecks(diff, lintScope);
      assert.equal(plan.vitest, "full", `${name}: ${diff.changed}`);
      assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [fullCommand], name);
      assert.deepEqual(commandsFor("lint", plan, lintScope), [], name);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("a root Markdown file alone selects the full vitest list and skips lint", () => {
  for (const file of ["README.md", "CONTRIBUTING.md"]) {
    assert.equal(classifyFile(file), "docs", file);
    const plan = pr([file]);
    assert.equal(plan.vitest, "full", file);
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [fullCommand], file);
    assert.deepEqual(commandsFor("lint", plan, lintScope), [], file);
  }
});

test("prose next to a source module selects the full vitest list and still lints the source file", () => {
  const plan = pr(["docs/api-route-inventory.json", "src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "full");
  assert.deepEqual(plan.lintFiles, ["src/components/terroir-ui/stepper.tsx"]);
  assert.deepEqual(commandsFor("vitest", plan, pilotArgs, repoRoot), [fullCommand]);
  assert.deepEqual(commandsFor("lint", plan, [...lintScope, "--max-warnings=0"]),
    [["pnpm", "exec", "eslint", "--max-warnings=0", "--", "src/components/terroir-ui/stepper.tsx"]]);
  // A prose file next to an unlinted source file lints nothing.
  assert.equal(pr(["README.md", "src/domains/cellar/value.ts"]).lint, "skip");
});

test("a source-only change keeps its related run and the api inventory is linted", () => {
  const plan = pr(["src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "related");
  assert.equal(commandsFor("vitest", plan, pilotArgs, repoRoot)[0][4], `--changed=${base}`);
  const inventory = pr(["src/lib/api-route-inventory/x.ts"], [], [...lintScope, "src/lib/api-route-inventory"]);
  assert.equal(inventory.vitest, "related");
  assert.deepEqual(inventory.lintFiles, ["src/lib/api-route-inventory/x.ts"]);
  assert.equal(pr(["src/lib/api-route-inventory/x.ts"]).lint, "skip");
});

test("one pilot component runs its related tests and lints that file with the same flags after --", () => {
  const plan = pr(["src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "related");
  const [related] = commandsFor("vitest", plan, pilotArgs, repoRoot);
  assert.deepEqual(related, ["pnpm", "exec", "vitest", "run", `--changed=${base}`, "--passWithNoTests", ...pilotArgs, ...liveExcludes]);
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
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [fullCommand]);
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
    assert.match(vitest.stdout, /^select-tests: vitest: run \(prose changed: run the full vitest list \(docs\/a\.md\)\)$/mu);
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

test("the whole-src scope passes its exclude flag to the related run and to the fs-reading run", () => {
  const args = ["src", "--exclude=src/test/contracts/**", "--maxWorkers=2"];
  const plan = pr(["src/app/layout.tsx"]);
  const commands = commandsFor("vitest", plan, args, repoRoot);
  assert.equal(commands.length, 2);
  assert.deepEqual(commands[0], ["pnpm", "exec", "vitest", "run", `--changed=${base}`, "--passWithNoTests", ...args, ...liveExcludes]);
  assert.ok(commands[1].includes("--exclude=src/test/contracts/**") && commands[1].includes("--maxWorkers=2"));
  assert.deepEqual(commandsFor("vitest", pr(["package.json"]), args, repoRoot), [["pnpm", "exec", "vitest", "run", ...args, ...liveExcludes]]);
});

test("the mandatory live-database suites are excluded on the full, related and fs-reading runs", () => {
  const live = liveDbSuites(repoRoot);
  assert.equal(live.length, 20);
  const args = ["src", "--exclude=src/test/contracts/**", "--maxWorkers=2"];
  // A pull request that touches a live suite itself (a module change selects the related run).
  const plan = pr([live[0], "src/app/layout.tsx"]);
  assert.equal(plan.vitest, "related");
  const commands = commandsFor("vitest", plan, args, repoRoot);
  const full = commandsFor("vitest", pr(["package.json"]), args, repoRoot);
  for (const command of [...commands, ...full]) {
    for (const file of live) assert.ok(command.includes(`--exclude=${file}`), `${file} excluded in: ${command.slice(0, 6).join(" ")}`);
  }
  // The fs-reading run never names a live suite as a file argument.
  for (const command of commands.slice(1)) for (const file of live) assert.ok(!command.includes(file));
  // The dry-run command line from the CLI carries the same flags.
  const dry = cli(["run", "vitest", "--event=push", "--dry-run", "src", "--exclude=src/test/contracts/**"], repoRoot);
  for (const file of live) assert.match(dry.stdout, new RegExp(`--exclude=${file.replace(/[.*+?^${}()|[\\\]]/gu, "\\$&")}`, "u"));
});
