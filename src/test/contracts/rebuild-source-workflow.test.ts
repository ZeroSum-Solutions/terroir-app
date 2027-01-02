// @vitest-environment node
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runBounded } from "../bounded-child";

const { load } = createRequire(import.meta.url)("js-yaml") as {
  load: (source: string) => unknown;
};
const root = process.cwd();
const activePath = ".github/workflows/rebuild-source.yml";
const archivePath = "scripts/release/inherited-workflows";
const inheritedHashes: Record<string, string> = {
  "ci-main-alert.yml": "42792eb9c04f086c212f26e5d2abdbc3e75282fb57f875e5295ad13805902252",
  "ci.yml": "1b75a17ae848db17e178dc50e3b9c199e3604f7d31bc367c9275e5f70e7a3c4e",
  "db-backup.yml": "f907e64d6e3d03de4c8c07f0c5cbfbe345027a33aea08b3381e3c19aa99c7ba5",
  "e2e-full.yml": "250a70b865e9d5b48e7be6115b2931e2ce7645fa1ec506401d05d6fa125ab556",
  "preview-health.yml": "21a68b544a17630837f497061f6f117fd34fa2085d3bed17196d108ec5087aef",
  "score.yml": "a7559f0f4c0e99aa977a6be8dc577df3df51f8924f68da3c00ce6d176ad963c9",
  "staging-smoke.yml": "172e509da41d047fe3967b4104bf88faf66d8730b11730710a2bef543aacf413",
};
const allowedActions = [
  "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
  "pnpm/action-setup@b906affcce14559ad1aafd4ab0e942779e9f58b1",
  "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
];
// The two admitted expressions: the event name, a GitHub-controlled enum, and the
// commit a push moved main from, a GitHub-controlled commit id (empty on schedule
// and workflow_dispatch; the selector ignores it on a pull request).
const eventArg = "--event=${{ github.event_name }} --base=${{ github.event.before }}";
const eventPlaceholder = "--event=EVENT --base=BASE";
const sourceVitestArgs = "src --exclude=src/test/contracts/** --maxWorkers=2";
const requiredContracts = [
  "src/test/contracts/rebuild-source-workflow.test.ts", "src/test/contracts/live-db-skip-banner.test.ts",
  "src/test/contracts/database-backup-workflow.test.ts", "src/test/contracts/preview-health-workflow.test.ts",
  "src/test/contracts/playwright-safety.test.ts",
];
const lintPaths = [
  "src/app/login", "src/app/api/pilot", "src/adapters/pilot", "src/adapters/agents", "src/adapters/sales",
  "src/lib/pilot", "src/lib/auth", "src/lib/security",
  "src/lib/api-route-inventory", "src/components/terroir-ui", "src/test/next-ten", "src/test/contracts", "src/app/pilot",
  "src/domains/personas", "src/domains/pilot", "src/domains/custody", "src/domains/agents",
  "scripts/release/rebuild-preflight.mjs", "scripts/release/rebuild-preflight.test.mjs",
  "scripts/local/candidate-target.test.mjs", "scripts/ci/select-tests.mjs", "scripts/ci/select-tests.test.mjs",
  "vitest.global-setup.ts", "scripts/db", "scripts/local/verify-phase.mjs", "scripts/local/verify-phase.test.mjs",
  "scripts/local/browser-run.mjs", "scripts/local/browser-run.test.mjs", "scripts/local/process-tree.mjs", "scripts/local/live-stack.mjs",
  "scripts/local/dev-local.mjs", "scripts/local/dev-local.test.mjs", "scripts/ci-commit-check.test.mjs",
  "e2e/pilot-scope.test.ts", "e2e/pilot-receiving.test.ts", "e2e/pilot-proposal-receiving.test.ts", "e2e/sign-in.ts",
  "e2e/pilot-people.test.ts", "e2e/pilot-safety.test.ts", "e2e/newcomer.ts", "e2e/moderator.ts", "e2e/wine-owners.ts", "e2e/open-feed.ts", "e2e/open-inbox.ts", "e2e/open-market.ts", "e2e/open-producers.ts", "e2e/readers.ts", "e2e/open-learn.ts", "e2e/open-clubs.ts", "e2e/pilot-wines.test.ts", "e2e/pilot-storage.test.ts", "e2e/pilot-inbox.test.ts", "e2e/pilot-clubs.test.ts", "e2e/pilot-market.test.ts", "e2e/pilot-feed.test.ts", "e2e/pilot-producers.test.ts", "e2e/pilot-readers.test.ts", "e2e/pilot-learn.test.ts", "e2e/two-people.ts", "e2e/sound-page.ts",
];
// Tracked scripts node tests that are not on the Release guard line, each with the
// reason. A file leaves this map in the same change that adds it to the line.
const NOT_ON_LINE: Record<string, string> = {
  "scripts/local/fresh-database-profile.test.mjs":
    "its reviewed manifest has drifted from the migration tree; waits for an owner decision",
  "scripts/local/next-ten-bootstrap-app.test.mjs":
    "pins the Node binary size and SHA-256 to one local build; fails on the Linux CI runner",
};
type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown> };
type Workflow = {
  name: string;
  on: unknown;
  permissions: unknown;
  concurrency: unknown;
  jobs: Record<string, Record<string, unknown> & { steps: Step[] }>;
};
const source = readFileSync(resolve(root, activePath), "utf8");
const workflow = load(source) as Workflow;

describe("candidate source CI boundary", () => {
  it("executes only the candidate workflow and retains every inherited byte", () => {
    const yamlFiles = (path: string) => readdirSync(resolve(root, path))
      .filter(name => /\.ya?ml$/u.test(name)).sort();
    expect(yamlFiles(".github/workflows")).toEqual(["rebuild-source.yml"]);
    expect(yamlFiles(archivePath)).toEqual(Object.keys(inheritedHashes).sort());
    for (const [name, hash] of Object.entries(inheritedHashes)) {
      const bytes = readFileSync(resolve(root, archivePath, name));
      expect(createHash("sha256").update(bytes).digest("hex"), name).toBe(hash);
    }
    expect(readFileSync(resolve(root, "scripts/release/rebuild-ci.template.yml"), "utf8"))
      .toBe(source);
  });

  it("uses only bounded source triggers, a nightly full run, read permission and hosted Ubuntu", () => {
    expect(Object.keys(workflow).sort()).toEqual(["concurrency", "jobs", "name", "on", "permissions"]);
    expect(workflow.name).toBe("Rebuild source checks");
    expect(workflow.on).toEqual({
      pull_request: { branches: ["main"] },
      push: { branches: ["main"] },
      // The whole suite: one daily run at an off-peak minute, and on demand with no inputs.
      schedule: [{ cron: "23 7 * * *" }],
      workflow_dispatch: {},
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.concurrency).toEqual({
      group: "rebuild-source-${{ github.event_name }}-${{ github.event.pull_request.number || github.run_id }}",
      "cancel-in-progress": "${{ github.event_name == 'pull_request' }}",
    });
    expect(Object.keys(workflow.jobs)).toEqual(["source"]);
    const job = workflow.jobs.source;
    expect(Object.keys(job).sort()).toEqual(["name", "runs-on", "steps", "timeout-minutes"]);
    expect(job.name).toBe("Rebuild source checks");
    expect(job["runs-on"]).toBe("ubuntu-latest");
    expect(job["timeout-minutes"]).toBe(25);
    expect(source).not.toMatch(/secrets\.|self-hosted|pull_request_target|workflow_run|inputs\./iu);
    // Pull requests cancel superseded runs; push, schedule and workflow_dispatch get one group per run.
    expect(workflow.concurrency).toMatchObject({ group: expect.stringContaining("github.event.pull_request.number || github.run_id") });
  });

  it("pins admitted actions and isolates every executable command", () => {
    const steps = workflow.jobs.source.steps;
    expect(steps.flatMap(step => step.uses ? [step.uses] : [])).toEqual(allowedActions);
    expect(steps[0].with).toEqual({
      ref: "${{ github.event.pull_request.head.sha || github.sha }}",
      "persist-credentials": false,
      "fetch-depth": 0,
    });
    expect(steps[1].with).toEqual({ version: "10.34.1" });
    expect(steps[2].with).toEqual({ "node-version-file": ".node-version" });
    for (const step of steps) {
      expect(Object.keys(step).every(key => ["name", "uses", "with", "run"].includes(key))).toBe(true);
      expect(Boolean(step.uses) !== Boolean(step.run)).toBe(true);
      for (const rawLine of step.run?.trim().split("\n") ?? []) {
        // Only the two admitted expressions, in that order and together.
        const line = rawLine.replace(eventArg, eventPlaceholder);
        expect(line).toMatch(/^bash scripts\/local\/candidate-env\.sh (?:(?:pnpm|node) |python3 scripts\/local\/next-ten\/fixture_cases\.test\.py$)/u);
        expect(line).not.toMatch(/secrets\.|https?:\/\/|\$\{|[;&|`]|\$\(|\b(?:supabase|railway|docker|curl|gh|deploy|migration|seed)\b/iu);
      }
    }
    expect(steps.find(step => step.run?.includes("pnpm install"))?.run)
      .toBe("bash scripts/local/candidate-env.sh pnpm install --frozen-lockfile --ignore-scripts");
  });

  it("pins every step's command exactly, so no gate can move or shrink unnoticed", () => {
    const steps = workflow.jobs.source.steps.filter(step => step.run);
    const runs = (step: Step) => (step.run ?? "").trim().split("\n");
    const named = (name: string) => {
      const found = steps.filter(step => step.name === name);
      expect(found, name).toHaveLength(1);
      return runs(found[0]);
    };
    const env = "bash scripts/local/candidate-env.sh ";
    expect(named("Frozen install without lifecycle scripts"))
      .toEqual([`${env}pnpm install --frozen-lockfile --ignore-scripts`]);
    expect(named("Release guard tests")).toEqual([`${env}node --test scripts/release/rebuild-preflight.test.mjs scripts/release/pilot-readiness.test.mjs scripts/local/candidate-target.test.mjs scripts/ci/select-tests.test.mjs scripts/local/verify-phase.test.mjs scripts/local/browser-run.test.mjs scripts/local/dev-local.test.mjs scripts/local/fresh-database-c5-auth-fixture.test.mjs scripts/local/fresh-database-c7-restore-profile.test.mjs scripts/local/fresh-database-c7-sql-fixture.test.mjs scripts/local/next-ten-bootstrap-policy.test.mjs scripts/db/db.test.mjs scripts/db/migrate.test.mjs scripts/db/account-race.test.mjs scripts/ci-commit-check.test.mjs scripts/check-file-cap.test.mjs scripts/db/sql-suites.test.mjs scripts/local/next-ten-adapter.test.mjs scripts/local/next-ten-bootstrap-lifecycle.test.mjs scripts/local/next-ten-startup-default.test.mjs scripts/local/fresh-database-c7-platform-fixture.test.mjs`]);
    expect(named("Fixture journal durability tests")).toEqual([`${env}python3 scripts/local/next-ten/fixture_cases.test.py`]);
    expect(named("Exact committed source preflight")).toEqual([`${env}node scripts/release/rebuild-preflight.mjs`]);
    expect(named("Select affected checks")).toEqual([`${env}node scripts/ci/select-tests.mjs plan ${eventArg}`]);
    expect(named("Typecheck")).toEqual([`${env}pnpm exec tsc --noEmit`]);
    expect(named("Affected source tests")).toEqual([
      `${env}node scripts/ci/select-tests.mjs run vitest ${eventArg} ${sourceVitestArgs}`]);
    expect(named("Required workflow contract suites exist")).toEqual([
      `${env}node scripts/ci/select-tests.mjs require ${requiredContracts.join(" ")}`]);
    expect(named("Workflow safety and archived contracts")).toEqual([
      `${env}pnpm exec vitest run src/test/contracts --maxWorkers=2`]);
    expect(named("Changed pilot and release surface lint")).toEqual([
      `${env}node scripts/ci/select-tests.mjs run lint ${eventArg} ${lintPaths.join(" ")}`]);
    expect(named("Design, size and source contract gates")).toEqual([
      "pnpm check:design", "pnpm check:file-size", "pnpm verify:api-contract",
      "pnpm verify:product-conformance", "pnpm verify:feature-ledger",
    ].map(command => `${env}${command}`));
    expect(named("Production compilation without provider credentials")).toEqual([`${env}pnpm build`]);
    expect(steps).toHaveLength(12);
    const commands = steps.flatMap(runs).join("\n");
    expect(commands).not.toMatch(/pnpm (?:test|coverage)\b|RUN_\w+_LIVE|playwright test/u);
  });

  it("runs every tracked scripts node test on the Release guard line or names why it does not", () => {
    const listed = runBounded("git", ["ls-files", "-z", "--", "scripts"], 30_000, { cwd: root });
    expect(listed.status, listed.stderr).toBe(0);
    const tracked = listed.stdout.split("\0").filter(file => file.endsWith(".test.mjs")).sort();
    expect(tracked.length).toBeGreaterThan(0);
    const guard = workflow.jobs.source.steps.filter(step => step.name === "Release guard tests");
    expect(guard).toHaveLength(1);
    const tokens = (guard[0].run ?? "").trim().split(/\s+/u);
    expect(tokens.slice(0, 4)).toEqual(["bash", "scripts/local/candidate-env.sh", "node", "--test"]);
    const onLine = tokens.slice(4);
    expect(new Set(onLine).size, "duplicate file on the line").toBe(onLine.length);
    for (const file of onLine) expect(tracked, `${file} is on the line but not tracked`).toContain(file);
    for (const [file, reason] of Object.entries(NOT_ON_LINE)) {
      expect(tracked, `${file} is in NOT_ON_LINE but not tracked`).toContain(file);
      expect(onLine, `${file} is on the line and in NOT_ON_LINE`).not.toContain(file);
      expect(reason.trim(), file).not.toBe("");
      expect(reason, file).not.toMatch(/[\r\n]/u);
    }
    expect(tracked.filter(file => !onLine.includes(file) && !(file in NOT_ON_LINE)), "tracked node tests on neither list")
      .toEqual([]);
  });

  it("names only required contract suites that exist on disk", () => {
    for (const required of requiredContracts) expect(existsSync(resolve(root, required)), required).toBe(true);
  });

  it("scopes only the pilot vitest and lint steps; every other gate always runs", () => {
    const runs = workflow.jobs.source.steps.flatMap(step => step.run ? [step.run.trim()] : []);
    const dispatch = runs.filter(run => run.includes("select-tests.mjs")).map(run => {
      expect(run.includes("select-tests.mjs require") || run.includes(eventArg), run).toBe(true);
      const tokens = run.replace(eventArg, eventPlaceholder).split(/\s+/u);
      expect(tokens.slice(0, 4)).toEqual(["bash", "scripts/local/candidate-env.sh", "node", "scripts/ci/select-tests.mjs"]);
      const run_ = tokens[4] === "run";
      expect(tokens[run_ ? 6 : 5], run).toBe(tokens[4] === "require" ? requiredContracts[0] : "--event=EVENT");
      if (tokens[4] !== "require") expect(tokens[run_ ? 7 : 6], run).toBe("--base=BASE");
      return run_ ? `run ${tokens[5]}` : tokens[4];
    });
    expect(dispatch).toEqual(["plan", "run vitest", "require", "run lint"]);
    // The selector's own unit tests are the only other mention, and they always run.
    expect(runs.filter(run => run.includes("select-tests") && !run.includes("select-tests.mjs")))
      .toEqual([expect.stringContaining("node --test")]);
    const selector = readFileSync(resolve(root, "scripts/ci/select-tests.mjs"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^\s*\/\/.*$/gmu, "");
    for (const command of [
      'vitest: Object.freeze(["pnpm", "exec", "vitest", "run"])',
      'lint: Object.freeze(["pnpm", "exec", "eslint"])',
      'MAIN_REF = "origin/main"',
      'FULL_EVENTS = Object.freeze(["schedule", "workflow_dispatch"])',
      'SHARED_PREFIXES = Object.freeze(["scripts/ci/"])',
    ]) expect(selector).toContain(command);
    expect(selector).not.toContain('"build"');
    const spawns = selector.match(/\bspawnSync\(/gu)?.length ?? 0;
    expect(spawns).toBeGreaterThan(0);
    expect(selector.match(/shell: false/gu)?.length).toBe(spawns);
    expect(selector).not.toMatch(
      /process\.env|shell: true|\bexec(?:Sync|File|FileSync)?\(|\bfork\(|\bspawn\(|writeFile|appendFile|createWriteStream|mkdir|rmSync|\brm\(|unlink|renameSync|copyFile|truncate|symlink|chmod|pnpm (?:test|coverage)\b|RUN_\w+_LIVE/u);
  });
});
