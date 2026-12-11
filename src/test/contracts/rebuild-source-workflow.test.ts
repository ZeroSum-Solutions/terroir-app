// @vitest-environment node
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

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
type Step = { uses?: string; run?: string; with?: Record<string, unknown> };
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

  it("uses only bounded source triggers, read permission and hosted Ubuntu", () => {
    expect(Object.keys(workflow).sort()).toEqual(["concurrency", "jobs", "name", "on", "permissions"]);
    expect(workflow.name).toBe("Rebuild source checks");
    expect(workflow.on).toEqual({
      pull_request: { branches: ["main"] },
      push: { branches: ["main"] },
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
    expect(source).not.toMatch(/secrets\.|self-hosted|pull_request_target|workflow_dispatch|schedule:/iu);
  });

  it("pins admitted actions and isolates every executable command", () => {
    const steps = workflow.jobs.source.steps;
    expect(steps.flatMap(step => step.uses ? [step.uses] : [])).toEqual(allowedActions);
    expect(steps[0].with).toEqual({
      ref: "${{ github.event.pull_request.head.sha || github.sha }}",
      "persist-credentials": false,
    });
    expect(steps[1].with).toEqual({ version: "10.34.1" });
    expect(steps[2].with).toEqual({ "node-version": "24.18.0" });
    for (const step of steps) {
      expect(Object.keys(step).every(key => ["name", "uses", "with", "run"].includes(key))).toBe(true);
      expect(Boolean(step.uses) !== Boolean(step.run)).toBe(true);
      for (const line of step.run?.trim().split("\n") ?? []) {
        expect(line).toMatch(/^bash scripts\/local\/candidate-env\.sh (?:(?:pnpm|node) |python3 scripts\/local\/next-ten\/fixture_cases\.test\.py$)/u);
        expect(line).not.toMatch(/secrets\.|https?:\/\/|\$\{|[;&|`]|\$\(|\b(?:supabase|railway|docker|curl|gh|deploy|migration|seed)\b/iu);
      }
    }
    expect(steps.find(step => step.run?.includes("pnpm install"))?.run)
      .toBe("bash scripts/local/candidate-env.sh pnpm install --frozen-lockfile --ignore-scripts");
  });

  it("requires source gates without claiming a provider-backed product run", () => {
    const commands = workflow.jobs.source.steps.map(step => step.run ?? "").join("\n");
    for (const required of [
      "node --test scripts/release/rebuild-preflight.test.mjs",
      "scripts/local/candidate-target.test.mjs", "python3 scripts/local/next-ten/fixture_cases.test.py",
      "node scripts/release/rebuild-preflight.mjs", "pnpm exec tsc --noEmit",
      "src/app/pilot", "src/domains/personas src/domains/pilot src/domains/custody",
      "src/adapters/pilot", "src/app/login", "src/components/terroir-ui", "src/test/next-ten",
      "src/app/api/pilot", "src/lib/pilot", "src/lib/auth",
      "src/test/contracts/rebuild-source-workflow.test.ts", "src/test/contracts/live-db-skip-banner.test.ts",
      "src/test/contracts/database-backup-workflow.test.ts",
      "src/test/contracts/preview-health-workflow.test.ts",
      "src/test/contracts/playwright-safety.test.ts", "pnpm exec eslint",
      "pnpm check:design", "pnpm check:file-size", "pnpm verify:api-contract",
      "pnpm verify:product-conformance", "pnpm verify:feature-ledger", "pnpm build",
    ]) expect(commands).toContain(required);
    expect(commands).not.toMatch(/pnpm (?:test|coverage)\b|RUN_\w+_LIVE|playwright test/u);
  });
});
