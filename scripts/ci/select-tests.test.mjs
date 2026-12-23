import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as selector from "./select-tests.mjs";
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
/** One git query in a throwaway repository, trimmed. */
const gitIn = (/** @type {string} */ dir, /** @type {string[]} */ ...args) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: dir, encoding: "utf8" }).trim();

// Every vitest command carries one --exclude per mandatory live-database suite (scripts/ci/live-db-suites.txt).
const liveExcludes = liveDbSuites(repoRoot).map(file => `--exclude=${file}`);
const fullCommand = ["pnpm", "exec", "vitest", "run", ...pilotArgs, ...liveExcludes];
/** The workflow's source vitest arguments: the whole src tree, contracts in their own step. */
const srcArgs = ["src", "--exclude=src/test/contracts/**", "--maxWorkers=2"];
const relatedSrc = (/** @type {string} */ from) =>
  ["pnpm", "exec", "vitest", "run", `--changed=${from}`, "--passWithNoTests", ...srcArgs, ...liveExcludes];
/** A full list is a vitest command that neither scopes by --changed nor names test files. */
const isFullList = (/** @type {string[]} */ command) =>
  !command.some(arg => arg.startsWith("--changed=") || (!arg.startsWith("-") && /\.test\.tsx?$/u.test(arg)));
/** The explicit fs-reading run of a related selection, over the real tree unless another root is given. */
const fsRun = (/** @type {string[]} */ changed, root = repoRoot) => {
  const commands = commandsFor("vitest", pr(changed), srcArgs, root);
  assert.equal(commands.length, 2, `${changed}: related run plus fs-reading run`);
  assert.ok(!commands.some(isFullList), `${changed}: no full list`);
  return commands[1];
};

/** Tests outside src/test/contracts that read docs with fs in their own source. */
const directDocReaders = [
  "src/lib/api-route-inventory/generator.test.ts", "src/lib/api-route-inventory/reconciliation.test.ts",
  "src/lib/api-route-inventory/verify-api-contract.test.ts", "src/lib/feature-ledger/verify-feature-ledger.test.ts",
  "src/lib/product-contract-conformance/generator.test.ts",
];
/** The one test that reads a docs/ file only through a helper (src/test/fixtures/pilot.ts reads a docs/plans manifest). */
const helperDocReader = "src/test/fixtures/pilot-live.test.ts";

test("a docs-only change selects the related run and the fs-reading run, and no full list", () => {
  for (const file of ["docs/runbooks/local-stack.md", "docs/api-route-inventory.json", "docs/new/file.txt",
    "README.md", "CONTRIBUTING.md", "e2e/notes.md"]) {
    assert.equal(classifyFile(file), "docs", file);
    const plan = pr([file]);
    assert.equal(plan.vitest, "related", file);
    assert.equal(plan.lint, "skip", file);
    const commands = commandsFor("vitest", plan, srcArgs, repoRoot);
    assert.deepEqual(commands[0], relatedSrc(base), file);
    assert.equal(commands.length, 2, file);
    assert.ok(!commands.some(isFullList), file);
    assert.deepEqual(commandsFor("lint", plan, lintScope), [], file);
  }
  // Deleted: the path stays in the changed list as well as the deleted list; a reader of it fails in the fs run.
  assert.equal(pr(["docs/old.md"], ["docs/old.md"]).vitest, "related");
  // Renamed out of docs/, as readDiff reports it (--no-renames): the source is changed and deleted, the destination
  // changed. Prose to prose stays related; prose moved to a path a test may read selects the full list.
  assert.equal(pr(["docs/moved.md", "notes/moved.md"], ["docs/moved.md"]).vitest, "related");
  assert.equal(pr(["docs/moved.json", "src/test/fixtures/moved.json"], ["docs/moved.json"]).vitest, "full");
});

test("a docs change runs every test that reads docs with fs in its own source", () => {
  const run = fsRun(["docs/feature-ledger.json"]);
  for (const file of directDocReaders) assert.ok(run.includes(file), file);
});

test("a docs change runs the test that reads docs through src/test/fixtures/pilot.ts", () => {
  assert.ok(fsRun(["docs/plans/2026-09-06-overnight-session/runs/20260906T074933Z/resource-manifest.json"]).includes(helperDocReader));
  assert.ok(fsReadingTests(repoRoot, ["src/test/fixtures"]).includes(helperDocReader));
});

/** Tracked src test files that exist in the tree: another process's untracked scratch files never count. */
function trackedSrcTests(root = repoRoot) {
  return execFileSync("git", ["--literal-pathspecs", "ls-files", "-z", "--", "src"], { cwd: root, encoding: "utf8" })
    .split("\0").filter(file => /\.test\.tsx?$/u.test(file) && existsSync(join(root, file)));
}

const guardText = ["MANDATORY", "live-DB suite"].join(" ");
/** Src tests whose own text or any local module they import (at any depth) holds the mandatory live-database guard. */
function guardedLiveSuites(root = repoRoot) {
  return trackedSrcTests(root).filter(file => selector.reaches(root, file, text => text.includes(guardText))).sort();
}

test("every src test outside the contracts that reads prose, directly or through a module it imports, is in the fs-reading run", () => {
  // Reads files with fs and names a docs path (a "docs" segment) or a Markdown file.
  const readsProse = (/** @type {string} */ text) =>
    /node:fs|["']fs(?:\/promises)?["']/u.test(text) && /(?:["'`/])docs(?:["'`/])|\.md["'`]/u.test(text);
  const tests = trackedSrcTests().filter(file => !file.startsWith("src/test/contracts/"));
  const readers = tests.filter(file => selector.reaches(repoRoot, file, readsProse));
  for (const file of [...directDocReaders, helperDocReader]) assert.ok(readers.includes(file), `trace finds ${file}`);
  const selected = new Set(fsReadingTests(repoRoot, ["src"]));
  for (const file of readers) assert.ok(selected.has(file), `${file} reads prose but the fs-reading run misses it`);
});

test("real git: an added, modified, deleted and renamed-out prose file each select the related run, not the full list", () => {
  const onMain = { "docs/keep.md": "a\n", "docs/gone.md": "b\n", "docs/moved.md": "c\n", "src/a/m.ts": "export {};\n" };
  // The rename lands on prose outside docs/, which alone selects the related run: only the source path in
  // diff.changed shows that the rename was read without rename detection.
  /** @type {Record<string, [Record<string, string>, string[], string[], string[]]>} name: branch files, removed, changed, deleted */
  const cases = {
    added: [{ "docs/added.md": "x\n" }, [], ["docs/added.md"], []],
    modified: [{ "docs/keep.md": "changed\n" }, [], ["docs/keep.md"], []],
    deleted: [{}, ["docs/gone.md"], ["docs/gone.md"], ["docs/gone.md"]],
    renamed: [{ "notes/moved.md": "c\n" }, ["docs/moved.md"], ["docs/moved.md", "notes/moved.md"], ["docs/moved.md"]],
  };
  for (const [name, [onBranch, remove, changed, deleted]] of Object.entries(cases)) {
    const dir = makeRepo(onMain, onBranch, remove);
    try {
      const diff = readDiff(dir, "pull_request");
      assert.deepEqual([...(diff.changed ?? [])].sort(), changed, name);
      assert.deepEqual(diff.deleted, deleted, name);
      const plan = selectChecks(diff, lintScope);
      assert.equal(plan.vitest, "related", `${name}: ${diff.changed}`);
      assert.ok(!commandsFor("vitest", plan, pilotArgs, dir).some(isFullList), name);
      assert.deepEqual(commandsFor("lint", plan, lintScope), [], name);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test("real git: a rename keeps its source path, so a fixture moved into docs/ still selects the full list", () => {
  const dir = makeRepo({ "src/test/fixtures/data.json": "{}\n" }, { "docs/data.json": "{}\n" }, ["src/test/fixtures/data.json"]);
  try {
    const diff = readDiff(dir, "pull_request");
    assert.deepEqual([...(diff.changed ?? [])].sort(), ["docs/data.json", "src/test/fixtures/data.json"]);
    assert.deepEqual(diff.deleted, ["src/test/fixtures/data.json"]);
    assert.equal(selectChecks(diff, lintScope).vitest, "full");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("prose next to a source module selects the related run and still lints the source file", () => {
  const plan = pr(["docs/api-route-inventory.json", "src/components/terroir-ui/stepper.tsx"]);
  assert.equal(plan.vitest, "related");
  assert.deepEqual(plan.lintFiles, ["src/components/terroir-ui/stepper.tsx"]);
  assert.ok(!commandsFor("vitest", plan, pilotArgs, repoRoot).some(isFullList));
  assert.deepEqual(commandsFor("lint", plan, [...lintScope, "--max-warnings=0"]),
    [["pnpm", "exec", "eslint", "--max-warnings=0", "--", "src/components/terroir-ui/stepper.tsx"]]);
  // A prose file next to an unlinted source file lints nothing.
  assert.equal(pr(["README.md", "src/domains/cellar/value.ts"]).lint, "skip");
  // Prose never hides a file a test may read: an "other" file in the same change still selects the full list.
  assert.equal(pr(["docs/a.md", "supabase/migrations/0170_agent_proposals.sql"]).vitest, "full");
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

test("the fs scan finds every import that resolves to src/test/fixtures/pilot, and no other ./pilot", () => {
  const dir = makeRepo({
    "src/test/fixtures/pilot.ts": 'import { readFileSync } from "node:fs";\n',
    "src/test/fixtures/same-dir.test.ts": 'import { createPilotFixture } from "./pilot";\n',
    "src/test/fixtures/sub/up-one.test.ts": 'import { createPilotFixture } from "../pilot";\n',
    "src/test/other/sibling.test.ts": 'import { createPilotFixture } from "../fixtures/pilot";\n',
    "src/lib/far/away.test.tsx": 'import { createPilotFixture } from "../../test/fixtures/pilot.ts";\n',
    "src/lib/alias.test.ts": "import { createPilotFixture } from '@/test/fixtures/pilot';\n",
    "src/lib/lazy.test.ts": 'const m = await import("../test/fixtures/pilot");\n',
    "src/a/pilot.ts": "export const local = 1;\n",
    "src/a/own-pilot.test.ts": 'import { local } from "./pilot";\n',
    "src/a/pilot-like.test.ts": 'import { x } from "../test/fixtures/pilot-scope-client";\n',
  }, {});
  try {
    assert.deepEqual(fsReadingTests(dir, ["src"]), ["src/lib/alias.test.ts", "src/lib/far/away.test.tsx", "src/lib/lazy.test.ts",
      "src/test/fixtures/same-dir.test.ts", "src/test/fixtures/sub/up-one.test.ts", "src/test/other/sibling.test.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("module specifiers: every import, require and vi module form, string or expression-free template", () => {
  const text = [
    'import a from "./static";', "import './side';", "export * from '@/re/export';", "import x from `./template-static`;",
    'await import("./dynamic");', "await import(`./template-dynamic`);", 'require("./req");', "require(`@/template-req`);",
    'vi.mock("./mock");', "vi.mock(`./template-mock`, () => ({}));", "vi.doMock('./do-mock');", "vi . mock(\n  './spaced'\n);",
    'await vi.importActual<typeof import("./typed")>("./actual");', "await vi.importActual<\n  typeof import('./t2')\n>(`./actual-2`);",
    'await vi.importMock("./import-mock");', 'vi.mock("./m", async importActual => importActual("./bare-actual"));',
    'const s = "./plain-string"; obj.require("./method"); myimportActual("./suffix"); x.import("./member");',
  ].join("\n");
  assert.deepEqual(selector.moduleSpecifiers(text), {
    specifiers: ["./static", "./side", "@/re/export", "./template-static", "./dynamic", "./template-dynamic", "./req",
      "@/template-req", "./mock", "./template-mock", "./do-mock", "./spaced", "./actual", "./actual-2", "./import-mock",
      "./m", "./bare-actual"],
    unresolvable: false,
  });
  // A template with an expression names no module the scan can resolve: it is left out and flagged.
  for (const form of ["import(`./${name}`)", "require(`@/x/${a}.ts`)", "vi.mock(`../${dir}/pilot`)",
    "vi.doMock(`./${x}`)", "vi.importActual(`${base}/m`)", "vi.importMock(`./${m}`)", "importActual(`./${m}`)"]) {
    assert.deepEqual(selector.moduleSpecifiers(`await ${form};`), { specifiers: [], unresolvable: true }, form);
  }
  assert.equal(selector.moduleSpecifiers("const s = `./${x}`; log(`${a}`);").unresolvable, false);
});

test("the guard scan follows every module form", () => {
  // The contract src/test/contracts/live-db-suites-excluded.test.ts imports this scan and holds the
  // fixture for the list; here each test file reaches the guard only through one newer form.
  const guard = `export function requireDb() { throw new Error("${guardText}: refusing"); }\n`;
  const helpers = { "src/test/live-guard.ts": guard, "src/test/live-wrapper.ts": 'export { requireDb } from "./live-guard";\n' };
  const forms = {
    "src/c/mock.test.ts": 'vi.mock("../test/live-guard");\n',
    "src/c/do-mock.test.ts": "vi.doMock('@/test/live-wrapper', () => ({}));\n",
    "src/c/actual.test.ts": 'await vi.importActual<\n  typeof import("vitest")\n>("../test/live-guard");\n',
    "src/c/import-mock.test.ts": 'await vi.importMock("@/test/live-guard");\n',
    "src/c/bare-actual.test.ts": 'vi.mock("vitest", async importActual => importActual("../test/live-guard"));\n',
    "src/c/template-dynamic.test.ts": "await import(`../test/live-guard`);\n",
    "src/c/template-require.test.ts": "require(`@/test/live-wrapper`);\n",
    "src/c/template-static.test.ts": "import { requireDb } from `../test/live-guard`;\n",
    "src/c/template-mock.test.ts": "vi.mock(`../test/live-guard`);\n",
    "src/c/optional-mock.test.ts": 'vi?.mock("../test/live-guard");\n',
    "src/c/plain-require.test.ts": 'require("@/test/live-wrapper");\n',
  };
  const unreached = {
    // An expression template is not resolvable: never counted as guarded, so the exclusion list never grows by guess.
    "src/d/expression.test.ts": "const name = 'live-guard';\nawait import(`../test/${name}`);\n",
    "src/d/not-a-module.test.ts": 'const s = "../test/live-guard"; x.require("../test/live-guard"); myimportActual("../test/live-guard");\n',
  };
  const dir = makeRepo({ ...helpers, ...forms, ...unreached }, {});
  try {
    assert.deepEqual(guardedLiveSuites(dir), Object.keys(forms).sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("import following works on the real tree: a test reaches fs only through an imported helper", () => {
  // Every listed live suite holds the guard in its own text, so the list comparison alone never takes a hop.
  const text = readFileSync(join(repoRoot, helperDocReader), "utf8");
  assert.ok(!/node:fs/u.test(text), "the helper reader does not read files itself");
  assert.ok(selector.localImports(repoRoot, helperDocReader, text).includes("src/test/fixtures/pilot.ts"));
  assert.ok(selector.reaches(repoRoot, helperDocReader, (/** @type {string} */ source) => /node:fs/u.test(source)));
  // The guard scan on the real tree equals the list, and every tracked src test with an unresolvable
  // specifier (outside the live suites) is in the fs-reading run.
  assert.deepEqual(guardedLiveSuites(), liveDbSuites(repoRoot));
  const live = new Set(liveDbSuites(repoRoot));
  const selected = new Set(fsReadingTests(repoRoot, ["src"]));
  for (const file of trackedSrcTests()) {
    if (live.has(file) || !selector.moduleSpecifiers(readFileSync(join(repoRoot, file), "utf8")).unresolvable) continue;
    assert.ok(selected.has(file), `${file} names a module with a template expression but is not in the fs-reading run`);
  }
});

test("the fs scan follows a template import of the pilot fixture and always runs an expression import", () => {
  const dir = makeRepo({
    "src/test/fixtures/pilot.ts": 'import { readFileSync } from "node:fs";\n',
    "src/lib/template.test.ts": "const m = await import(`../test/fixtures/pilot`);\n",
    "src/lib/template-alias.test.ts": "vi.mock(`@/test/fixtures/pilot.ts`, () => ({}));\n",
    "src/lib/template-static.test.ts": "import { createPilotFixture } from `../test/fixtures/pilot`;\n",
    "src/lib/expression.test.ts": "const m = await vi.importActual(`./${name}`);\n",
    "src/a/pilot.ts": "export const local = 1;\n",
    "src/a/own-pilot.test.ts": "const m = await import(`./pilot`);\n",
    "src/a/pure.test.ts": "const s = `./${x}`;\n",
  }, {});
  try {
    assert.deepEqual(fsReadingTests(dir, ["src"]), ["src/lib/expression.test.ts", "src/lib/template-alias.test.ts",
      "src/lib/template-static.test.ts", "src/lib/template.test.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an expression-template import() with a leading comment is in the fs-reading run", () => {
  const dir = makeRepo({ "src/a/vite-ignore.test.ts": "const m = await import(/* @vite-ignore */ `./${name}`);\n" }, {});
  try {
    assert.deepEqual(fsReadingTests(dir, ["src"]), ["src/a/vite-ignore.test.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the guard is reached through a comment-prefixed vi.mock and a nested-generic vi.importActual", () => {
  const dir = makeRepo({
    "src/test/live-guard.ts": `throw new Error("${guardText}");\n`,
    "src/c/comment.test.ts": 'vi.mock(/* hoisted */ "../test/live-guard");\n',
    "src/c/line-comment.test.ts": "vi.doMock( // the real module\n  '../test/live-guard');\n",
    "src/c/generic.test.ts": 'await vi.importActual<Record<string, Map<string, number>>>("../test/live-guard");\n',
    "src/c/braces.test.ts": 'await vi.importActual<{ a: string; b: number }>("../test/live-guard");\n',
  }, {});
  try {
    for (const file of ["comment", "line-comment", "generic", "braces"]) {
      assert.equal(selector.reaches(dir, `src/c/${file}.test.ts`, (/** @type {string} */ text) => text.includes(guardText)), true, file);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("type arguments nested deeper than the pattern follows put the test in the fs-reading run", () => {
  // The safe direction: the specifier is not followed, so the test always runs instead of being skipped.
  const dir = makeRepo({
    "src/a/deep.test.ts": 'await vi.importActual<(cb: (n: number) => void) => void>("./deep");\n',
    "src/a/deep.ts": "export const deep = 1;\n",
    "src/a/pure.test.ts": 'await vi.importActual<{ a: string }>("./deep");\n',
  }, {});
  try {
    assert.deepEqual(fsReadingTests(dir, ["src"]), ["src/a/deep.test.ts"]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a specifier the scan cannot resolve marks the text unresolvable; a literal or no argument does not", () => {
  const unresolvable = [
    "import(/* @vite-ignore */ `./${name}`)", "vi.mock(/* c */ `../${dir}/m`)",
    "vi.importActual<Record<string, Map<string, number>>>(`./${a}`)", "vi.importActual<{ a: string; b: number }>(`./${x}`)",
    // Type arguments deeper than the pattern follows: never silently dropped, always unresolvable.
    'vi.importActual<(cb: (n: number) => void) => void>("./deep")',
    "const p = `./${x}`; await import(p)", 'import("./" + x)', "require(`./a` + x)", "vi?.mock(p)", "vi.doMock(path, () => ({}))",
  ];
  for (const form of unresolvable) assert.deepEqual(selector.moduleSpecifiers(`${form};`), { specifiers: [], unresolvable: true }, form);
  const resolvable = {
    'vi.mock(/* hoisted */ "./c")': ["./c"], "import(\n  // why\n  './l')": ["./l"], 'vi?.mock("./q")': ["./q"],
    'vi.importActual<Record<string, Map<string, number>>>("./a")': ["./a"], 'vi.importActual<{ a: string; b: number }>("./b")': ["./b"],
    'vi.mock(import("./v"))': ["./v"], "importActual()": [], "x.import(p); myrequire(p); obj.require(q)": [],
    'vi.mock("./f", async importActual => ({ ...(await importActual<typeof import("./f")>()) }))': ["./f", "./f"],
  };
  for (const [form, specifiers] of Object.entries(resolvable)) {
    assert.deepEqual(selector.moduleSpecifiers(`${form};`), { specifiers, unresolvable: false }, form);
  }
});

test("a root Markdown file whose name starts with a dot is a root dotfile: every full list", () => {
  for (const file of [".notes.md", ".github.md"]) {
    assert.equal(classifyFile(file), "shared", file);
    assert.equal(pr([file]).vitest, "full", file);
  }
  for (const file of ["README.md", "docs/.hidden.md", "e2e/.notes.md"]) assert.equal(classifyFile(file), "docs", file);
});

test("each kept shared file selects every full list", () => {
  for (const file of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.json", "vitest.config.ts",
    "vitest.setup.ts", "vitest.global-setup.ts", "eslint.config.mjs", "next.config.ts", "postcss.config.mjs", ".node-version",
    ".github/workflows/rebuild-source.yml", "scripts/release/rebuild-ci.template.yml",
    "scripts/ci/select-tests.mjs", "scripts/ci/live-db-suites.txt", "scripts/ci/brand-new.mjs",
    "scripts/local/candidate-env.sh", "scripts/local/candidate-target.mjs"]) {
    const plan = pr(["src/components/terroir-ui/stepper.tsx", file]);
    assert.equal(classifyFile(file), "shared", file);
    assert.equal(plan.vitest, "full", file);
    assert.equal(plan.lint, "full", file);
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs), [fullCommand]);
    assert.deepEqual(commandsFor("lint", plan, lintScope), [["pnpm", "exec", "eslint", ...lintScope]]);
  }
  assert.equal(classifyFile("README.md"), "docs");
});

/** Every root file in the current tree, from git. */
const trackedRootFiles = () => execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
  .split("\0").filter(file => file && !file.includes("/"));
/** The known plain root files: data and deploy files no install, tool or test configuration reads. */
const plainRoot = ["app_spec.txt", "claude-progress.txt", "components.json", "railway.toml", "railway.worker.toml"];

test("a known plain root file selects the related run, with the fs-reading run carrying its readers", () => {
  assert.deepEqual([...(selector.PLAIN_ROOT_FILES ?? [])].sort(), plainRoot);
  for (const file of plainRoot) {
    assert.equal(classifyFile(file), "root", file);
    const plan = pr([file]);
    assert.equal(plan.vitest, "related", file);
    assert.equal(plan.lint, "skip", file);
    assert.deepEqual(commandsFor("vitest", plan, srcArgs, repoRoot)[0], relatedSrc(base), file);
  }
  // app_spec.txt is read with fs by the feature-ledger verifier test: the fs-reading run carries it.
  assert.ok(fsRun(["app_spec.txt"]).includes("src/lib/feature-ledger/verify-feature-ledger.test.ts"));
  // .github/ and config/ are no longer shared prefixes: only the workflow file is.
  for (const file of ["config/eslint-rules.mjs", ".github/CODEOWNERS"]) {
    assert.notEqual(classifyFile(file), "shared", file);
    assert.notEqual(pr([file]).lint, "full", file);
  }
});

test("any other root file fails closed: a dotfile, a config or rc file, a root module or a new name selects every full list", () => {
  for (const file of [".npmrc", ".nvmrc", "foo.config.mjs", "vite.config.ts", ".prettierrc", ".eslintrc.json", "biome.json",
    ".gitignore", ".gitleaks.toml", ".railwayignore", ".env.example", ".env.local.example",
    "instrumentation.ts", "instrumentation-client.ts", "playwright.config.ts", "sentry.server.config.ts",
    "sentry.edge.config.ts", "LICENSE", "Makefile"]) {
    assert.equal(classifyFile(file), "shared", file);
    const plan = pr(["docs/a.md", file]);
    assert.equal(plan.vitest, "full", file);
    assert.equal(plan.lint, "full", file);
    assert.deepEqual(commandsFor("vitest", plan, srcArgs, repoRoot), [["pnpm", "exec", "vitest", "run", ...srcArgs, ...liveExcludes]], file);
  }
  // Every root file in the tree is prose, a known plain file or a full-list file: nothing else is narrowed.
  for (const file of trackedRootFiles()) {
    const expected = file.endsWith(".md") && !file.startsWith(".") ? "docs" : plainRoot.includes(file) ? "root" : "shared";
    assert.equal(classifyFile(file), expected, file);
  }
});

test("no change selects the vitest skip: every changed path runs at least the related tests", () => {
  const samples = ["docs/a.md", "README.md", "railway.toml", "src/a/m.ts", "supabase/x.sql", "package.json", ".npmrc"];
  for (let mask = 1; mask < 1 << samples.length; mask++) {
    const changed = samples.filter((_, index) => mask & (1 << index));
    assert.notEqual(pr(changed).vitest, "skip", changed.join(" "));
    assert.notEqual(pr(changed, changed).vitest, "skip", `deleted ${changed.join(" ")}`);
  }
});

test("a src/test helper change selects the tests that import it, not every full list", () => {
  for (const file of ["src/test/render.tsx", "src/test/live-db-target.ts", "src/test/fixtures/pilot-scope-client.ts",
    "src/test/mocks/brand-new.ts", "src/test/contracts/agent-action-map.helpers.ts", "src/test/contracts/brand-new.test.ts"]) {
    assert.equal(classifyFile(file), "module", file);
    const plan = pr([file]);
    assert.equal(plan.vitest, "related", file);
    assert.notEqual(plan.lint, "full", file);
    // vitest --changed walks its import graph from the changed helper to every test that imports it.
    const commands = commandsFor("vitest", plan, srcArgs, repoRoot);
    assert.deepEqual(commands[0], relatedSrc(base), file);
    assert.ok(!commands.some(isFullList), file);
  }
  // A changed src/test module inside the lint scope is linted on its own.
  assert.deepEqual(pr(["src/test/contracts/agent-action-map.helpers.ts"], [], ["src/test/contracts"]).lintFiles,
    ["src/test/contracts/agent-action-map.helpers.ts"]);
  // Fixture data under src/test is "other": a test may read it with fs, so it keeps the full list.
  assert.equal(classifyFile("src/test/fixtures/brand-new.json"), "other");
  assert.equal(pr(["src/test/fixtures/brand-new.json"]).vitest, "full");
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

test("workflow_dispatch and schedule run every full list, whatever the history or base says", () => {
  const failing = () => { throw new Error("git must not be read for a full-suite event"); };
  for (const event of ["workflow_dispatch", "schedule"]) {
    const plan = selectChecks({ event, base, changed: ["docs/only.md"], deleted: [] }, lintScope);
    assert.equal(plan.vitest, "full", event);
    assert.equal(plan.lint, "full", event);
    assert.equal(readDiff(".", event, { lines: failing, paths: failing }, base).changed, null, event);
  }
  const dir = makeRepo({}, { "src/app/pilot/a.ts": "export {};\n" });
  try {
    const before = gitIn(dir, "rev-parse", "origin/main");
    for (const event of ["workflow_dispatch", "schedule"]) {
      for (const baseArg of [[], [`--base=${before}`], ["--base="]]) {
        const plan = cli(["plan", `--event=${event}`, ...baseArg], dir);
        assert.equal(plan.status, 0, plan.stderr);
        assert.equal(JSON.parse(plan.stdout).vitest, "full", `${event} ${baseArg}`);
        const run = cli(["run", "vitest", `--event=${event}`, ...baseArg, "--dry-run", "src/app/pilot", "--maxWorkers=2"], dir);
        assert.match(run.stdout, /vitest run src\/app\/pilot --maxWorkers=2\n$/u, `${event} ${baseArg}`);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("any other event runs every full list without reading git", () => {
  for (const event of ["merge_group", "pull_request_target", "", null]) {
    const plan = selectChecks({ event, base, changed: ["docs/only.md"], deleted: [] }, lintScope);
    assert.equal(plan.vitest, "full", String(event));
    assert.equal(plan.lint, "full", String(event));
  }
  const failing = () => { throw new Error("git must not be read"); };
  assert.equal(readDiff(".", null, { lines: failing, paths: failing }, base).changed, null);
  assert.equal(readDiff(".", "merge_group", { lines: failing, paths: failing }, base).changed, null);
  // A push without a usable base never reaches git either.
  for (const before of [null, "", "0".repeat(40)]) {
    assert.equal(readDiff(".", "push", { lines: failing, paths: failing }, before).changed, null, String(before));
  }
});

/** @param {Record<string, string[] | null>} answers a fake git keyed by the joined argument list */
const fakeGit = answers => ({
  lines: (/** @type {string[]} */ args) => answers[args.join(" ")] ?? null,
  paths: (/** @type {string[]} */ args) => answers[args.join(" ")] ?? null,
});
const pushHead = "c".repeat(40);
const pushAnswers = {
  "rev-parse HEAD": [pushHead], [`rev-parse --verify --quiet ${base}^{commit}`]: [base],
  [`merge-base --is-ancestor ${base} HEAD`]: [],
  [`diff -z --name-only --no-renames ${base}...${pushHead}`]: ["src/app/pilot/a.ts", "docs/b.md"],
  [`diff -z --name-only --no-renames --diff-filter=D ${base}...${pushHead}`]: [],
};

test("a push with a valid base scopes to the pushed range", () => {
  const diff = readDiff(".", "push", fakeGit(pushAnswers), base);
  assert.deepEqual(diff, { event: "push", base, changed: ["src/app/pilot/a.ts", "docs/b.md"], deleted: [] });
  const plan = selectChecks(diff, lintScope);
  assert.equal(plan.vitest, "related");
  assert.deepEqual(plan.lintFiles, ["src/app/pilot/a.ts"]);
  assert.deepEqual(commandsFor("vitest", plan, srcArgs, repoRoot)[0], relatedSrc(base));
  // A shared file in the pushed range still selects every full list.
  const shared = readDiff(".", "push", fakeGit({ ...pushAnswers,
    [`diff -z --name-only --no-renames ${base}...${pushHead}`]: ["package.json"] }), base);
  assert.equal(selectChecks(shared, lintScope).vitest, "full");

  // Real git and the CLI: the base is the pushed-from commit, and --base never reaches vitest or eslint.
  const dir = makeRepo({ "src/app/pilot/a.test.ts": "export {};\n" }, { "src/app/pilot/a.ts": "export const a = 1;\n" });
  try {
    const before = gitIn(dir, "rev-parse", "origin/main");
    const real = readDiff(dir, "push", undefined, before);
    assert.deepEqual(real, { event: "push", base: before, changed: ["src/app/pilot/a.ts"], deleted: [] });
    const plan = cli(["plan", "--event=push", `--base=${before}`], dir);
    assert.equal(plan.status, 0, plan.stderr);
    assert.equal(JSON.parse(plan.stdout).vitest, "related");
    const run = cli(["run", "vitest", "--event=push", `--base=${before}`, "--dry-run", "src/app/pilot", "--maxWorkers=2"], dir);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, new RegExp(`vitest run --changed=${before} --passWithNoTests src/app/pilot --maxWorkers=2\n`, "u"));
    const lint = cli(["run", "lint", "--event=push", `--base=${before}`, "--dry-run", "src/app/pilot", "--max-warnings=0"], dir);
    assert.match(lint.stdout, /eslint --max-warnings=0 -- src\/app\/pilot\/a\.ts\n$/u);
    for (const output of [run.stdout, lint.stdout]) assert.doesNotMatch(output, /--base=/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a push with an all-zero, missing, malformed, unknown or non-ancestor base runs every full list", () => {
  for (const before of [null, "", "0".repeat(40), "abc", base.toUpperCase(), `${base}\n`, `${base}~1`, "HEAD"]) {
    const diff = readDiff(".", "push", fakeGit(pushAnswers), before);
    assert.equal(diff.base, null, String(before));
    const plan = selectChecks(diff, lintScope);
    assert.equal(plan.vitest, "full", String(before));
    assert.equal(plan.lint, "full", String(before));
  }
  // Any failed git query (unknown commit, not an ancestor of HEAD, unreadable diff) is full.
  for (const dropped of Object.keys(pushAnswers)) {
    const { [dropped]: _gone, ...rest } = pushAnswers;
    assert.equal(selectChecks(readDiff(".", "push", fakeGit(rest), base), lintScope).vitest, "full", dropped);
  }
  const dir = makeRepo({}, { "src/app/pilot/a.ts": "export {};\n" });
  try {
    const orphan = gitIn(dir, "commit-tree", gitIn(dir, "rev-parse", "HEAD^{tree}"), "-m", "unrelated");
    for (const before of ["f".repeat(40), orphan, "0".repeat(40), ""]) {
      assert.equal(readDiff(dir, "push", undefined, before).changed, null, before);
      const plan = cli(["plan", "--event=push", `--base=${before}`], dir);
      assert.equal(plan.status, 0, plan.stderr);
      assert.equal(JSON.parse(plan.stdout).vitest, "full", before);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a pull request ignores --base and keeps the merge base with main", () => {
  const head = "c".repeat(40);
  const other = "d".repeat(40);
  const answers = {
    "rev-parse HEAD": [head], "merge-base origin/main HEAD": [base],
    [`diff -z --name-only --no-renames ${base}...${head}`]: ["src/app/pilot/a.ts"],
    [`diff -z --name-only --no-renames --diff-filter=D ${base}...${head}`]: [],
  };
  assert.deepEqual(readDiff(".", "pull_request", fakeGit(answers), other),
    { event: "pull_request", base, changed: ["src/app/pilot/a.ts"], deleted: [] });
  const dir = makeRepo({}, { "src/app/pilot/a.ts": "export {};\n" });
  try {
    const mergeBase = gitIn(dir, "rev-parse", "origin/main");
    const head = gitIn(dir, "rev-parse", "HEAD");
    const run = cli(["run", "vitest", "--event=pull_request", `--base=${head}`, "--dry-run", "src/app/pilot"], dir);
    assert.match(run.stdout, new RegExp(`--changed=${mergeBase} `, "u"));
    assert.doesNotMatch(run.stdout, /--base=/u);
  } finally { rmSync(dir, { recursive: true, force: true }); }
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
    assert.match(vitest.stdout, /^select-tests: vitest: run \(prose or root files changed \(docs\/a\.md\): run the related tests and every test that reads files with fs\)$/mu);
    assert.doesNotMatch(vitest.stdout, /vitest run src\/lib\/api-route-inventory\n/u);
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
  // The list file is the only place to change: it equals the src tests that reach the guard, directly or through imports.
  assert.ok(live.length > 0);
  assert.deepEqual(live, guardedLiveSuites());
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

/** An untracked test file that holds the live-suite guard text and reads files with fs. */
const scratchTestText = () =>
  `// ${["MANDATORY", "live-DB suite"].join(" ")}\nimport { readFileSync } from "node:fs";\nreadFileSync("x");\n`;

test("an untracked scratch test under src enters neither the guard comparison nor the fs-reading run", () => {
  // Only committed files are tested in CI, so only tracked files may be selected or compared. The files sit in a
  // repository of their own: inside the real src, a build or a suite that scans it would trip over them as they vanish.
  const root = makeRepo({ "src/a-live.test.ts": scratchTestText(), "src/reads.test.ts": 'import "node:fs";\n',
    "scripts/ci/live-db-suites.txt": "src/a-live.test.ts\n" }, {});
  const rel = "src/zz-scratch";
  try {
    mkdirSync(join(root, rel, "nested"), { recursive: true });
    writeFileSync(join(root, rel, "a-live.test.ts"), scratchTestText());
    writeFileSync(join(root, rel, "nested", "reads.test.tsx"), scratchTestText());
    const scratch = [`${rel}/a-live.test.ts`, `${rel}/nested/reads.test.tsx`];
    const guarded = guardedLiveSuites(root);
    const fsSrc = fsReadingTests(root, ["src"]);
    for (const file of scratch) {
      assert.ok(!guarded.includes(file), `${file} entered the guard comparison`);
      assert.ok(!fsSrc?.includes(file), `${file} entered the fs-reading list`);
    }
    assert.deepEqual(fsSrc, ["src/a-live.test.ts", "src/reads.test.ts"]);
    assert.deepEqual(fsReadingTests(root, [rel, scratch[0]]), []);
    assert.deepEqual(guarded, ["src/a-live.test.ts"]);
    assert.deepEqual(guarded, liveDbSuites(root));
    const run = fsRun(["src/app/layout.tsx"], root);
    assert.ok(run.includes("src/reads.test.ts"), "the tracked reader is in the fs-reading run");
    for (const file of scratch) assert.ok(!run.includes(file), `${file} entered the fs-reading run`);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("real git: untracked test files under a scope path, or named as one, are never selected", () => {
  const dir = makeRepo({ "src/a/reads.test.ts": 'import { readFileSync } from "node:fs";\n' }, {});
  try {
    writeFileSync(join(dir, "src/a/untracked.test.ts"), scratchTestText());
    mkdirSync(join(dir, "src/new"));
    writeFileSync(join(dir, "src/new/untracked.test.ts"), scratchTestText());
    assert.deepEqual(fsReadingTests(dir, ["src"]), ["src/a/reads.test.ts"]);
    assert.deepEqual(fsReadingTests(dir, ["src/a/untracked.test.ts", "src/new"]), []);
    // A tracked file deleted from the worktree is not read.
    rmSync(join(dir, "src/a/reads.test.ts"));
    assert.deepEqual(fsReadingTests(dir, ["src"]), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("when git cannot list the scope, the related selection fails closed to the full list", () => {
  // A .git file that points nowhere stops git from finding any repository, here or above.
  const dir = mkdtempSync(join(tmpdir(), "select-tests-nogit-"));
  try {
    writeFileSync(join(dir, ".git"), "gitdir: ./missing\n");
    mkdirSync(join(dir, "src/a"), { recursive: true });
    writeFileSync(join(dir, "src/a/reads.test.ts"), 'import { readFileSync } from "node:fs";\n');
    assert.equal(fsReadingTests(dir, ["src"]), null);
    const plan = pr(["src/a/m.ts"]);
    assert.equal(plan.vitest, "related");
    assert.deepEqual(commandsFor("vitest", plan, pilotArgs, dir), [["pnpm", "exec", "vitest", "run", ...pilotArgs]]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
