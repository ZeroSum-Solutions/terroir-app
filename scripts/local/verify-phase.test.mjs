// node --test scripts/local/verify-phase.test.mjs — pure checks; no stack needed.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { closeSync, mkdtempSync, mkdirSync, openSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  PGTAP_PRELUDE, analyzePlaywright, assertGuardedLiveSuites, analyzeVitest, assertPathsExist, classify, e2eEnvironment, inlineIncludes, parseTap,
  sqlSuiteScript, verdict,
} from "./verify-phase.mjs";
import * as phase from "./verify-phase.mjs";
import {
  BROWSER_SPECS, appPortHeld, failOnStackChange, holdSignals, runPlaywright, superviseChild, trackTree,
} from "./browser-run.mjs";
import { assertStackUnchanged } from "./live-stack.mjs";
import { DATA_DIRECTORY, DB_VOLUME, LEGACY_HISTORY_FLAG, NETWORK, OWNED_ENDPOINTS } from "../db/stack.mjs";
import * as admission from "./live-suite-admission.mjs";
import { CANDIDATE, REPO_ROOT } from "./candidate-target.mjs";

const { EXEMPT_MODULES } = admission;

test("paths go to their runners; --project needs an e2e path", () => {
  const groups = classify(["supabase/tests/x.test.sql", "src/app/api/pilot/receiving"]);
  assert.deepEqual(groups, {
    e2e: [], sql: ["supabase/tests/x.test.sql"], live: [], unit: ["src/app/api/pilot/receiving"], projects: [],
  });
  assert.throws(() => classify([]), /usage/);
  assert.throws(() => classify(["src/x", "--project=iphone"]), /no e2e path/);
});

test("exactly three browser specs are admitted, named exactly; every other e2e path is refused", () => {
  assert.deepEqual([...BROWSER_SPECS], ["e2e/pilot-scope.test.ts", "e2e/pilot-receiving.test.ts", "e2e/pilot-proposal-receiving.test.ts"]);
  assert.deepEqual(classify([...BROWSER_SPECS]).e2e, [...BROWSER_SPECS]);
  assertPathsExist([...BROWSER_SPECS]);
  for (const refused of [
    "e2e/pour-flow.test.ts", "e2e/demo-critical-journeys.test.ts", "e2e/next-ten/receiving.ts", "e2e/next-ten/x.test.ts",
    "e2e/../e2e/pilot-scope.test.ts", "src/../e2e/pilot-scope.test.ts", "e2e/next-ten/../pilot-scope.test.ts",
    "./e2e/pilot-scope.test.ts", "e2e//pilot-scope.test.ts", "e2e/pilot-scope.test.ts/", "e2e/pilot-scope", "e2e/pilot", "e2e/x.sql",
  ]) {
    assert.throws(() => classify([refused]), /REFUSING: .* is not an admitted browser spec/, refused);
    assert.throws(() => classify(["e2e/pilot-scope.test.ts", refused]), /not an admitted browser spec/, refused);
  }
  assert.throws(() => classify(["../e2e/pilot-scope.test.ts"]), /leaves the repository/);
});

test("--allow-legacy-history is taken for stack runs only, spelled exactly", () => {
  const allows = (...argv) => phase.parseRun(argv).allowLegacy;
  assert.equal(allows("supabase/tests/x.sql", LEGACY_HISTORY_FLAG), true);
  assert.equal(allows(LEGACY_HISTORY_FLAG, "e2e/pilot-scope.test.ts"), true);
  assert.equal(allows("supabase/tests/x.sql"), false);
  for (const near of ["--allow-legacy-history=true", "--allow-legacy", "--ALLOW-LEGACY-HISTORY"]) {
    assert.throws(() => phase.parseRun(["supabase/tests/x.sql", near]), /is not accepted/, near);
  }
  assert.throws(() => phase.parseRun(["src/x", LEGACY_HISTORY_FLAG]), /only unit paths were given/);
});

test("browser specs are never mixed with live suites, in either order; SQL and unit paths may join them", () => {
  const live = "src/adapters/agents/tools/agent-tools-live.test.ts";
  for (const mixed of [["e2e/pilot-scope.test.ts", live], [live, "e2e/pilot-scope.test.ts"]]) {
    assert.throws(() => classify(mixed), /browser specs and live suites run separately/);
  }
  const groups = classify(["e2e/pilot-scope.test.ts", "supabase/tests/x.test.sql", "src/x"]);
  assert.deepEqual([groups.e2e, groups.sql, groups.unit], [["e2e/pilot-scope.test.ts"], ["supabase/tests/x.test.sql"], ["src/x"]]);
});

test("a src/**/*-live.test.ts file is a live Vitest suite; a directory stays a unit path", () => {
  const groups = classify(["src/adapters/agents/tools/agent-tools-live.test.ts", "src/adapters/agents", "src/test/fixtures/pilot-fresh-live.test.ts"]);
  assert.deepEqual(groups.live, ["src/adapters/agents/tools/agent-tools-live.test.ts", "src/test/fixtures/pilot-fresh-live.test.ts"]);
  assert.deepEqual(groups.unit, ["src/adapters/agents"]);
  assert.throws(() => classify(["src/adapters/agents/tools/agent-tools-live.test.ts", "--project=iphone"]), /no e2e path/);
});

test("every other flag is refused, so none can pick another config, add retries or filter tests out", () => {
  for (const flag of ["--config=x.ts", "--retries=3", "-g", "--grep=foo", "--update-snapshots", "--project=a b", "--project=", "--reporter=dot", "-c"]) {
    assert.throws(() => classify(["src/x", flag]), /not accepted/, flag);
  }
});

test("paths must be repo-relative; SQL only from supabase/tests; e2e only *.test.ts", () => {
  for (const bad of ["supabase/tests/0153_stock_ledger_down_assertions.sql", "supabase/tests/fixtures/0153_stock_ledger.sql", "supabase/tests/0153-concurrency/receive-race.sql", "/etc/passwd", "../x", "src/../../x", "supabase/migrations/down/0001_x.sql", "supabase/migrations/0001_x.sql", "db/x.sql", "e2e/x.sql", "e2e/helper.ts", ".", ""]) {
    assert.throws(() => classify([bad]), /REFUSING|usage/, bad);
  }
  assert.deepEqual(classify(["supabase/tests/0153_stock_ledger.sql"]).sql, ["supabase/tests/0153_stock_ledger.sql"]);
});

test("a missing path or a directory fails even when other paths exist", () => {
  const root = mkdtempSync(join(tmpdir(), "verify-phase-"));
  try {
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src/a.test.ts"), "");
    assertPathsExist(["src/a.test.ts"], root);
    assert.throws(() => assertPathsExist(["src/a.test.ts", "src/nope.test.ts"], root), /does not exist/);
    symlinkSync("/etc", join(root, "src/out"));
    assert.throws(() => assertPathsExist(["src/out"], root), /outside the repository/);
    // A directory or a partial name would be a vitest substring filter: refused.
    mkdirSync(join(root, "src/adapters"));
    writeFileSync(join(root, "src/adapters/b.test.ts"), "");
    assert.throws(() => assertPathsExist(["src/adapters"], root), /REFUSING: src\/adapters is not a file/);
    assert.throws(() => assertPathsExist(["src/adapters/b"], root), /does not exist/);
    assertPathsExist(["src/adapters/b.test.ts"], root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("TAP: one plan above zero, numbered results only, skips counted, a short plan fails", () => {
  assert.deepEqual(parseTap("1..3\nok 1 - a\nnot ok 2 - b\nok 3 - c # SKIP later\n"), { passed: 1, failed: 1, skipped: 1 });
  assert.deepEqual(parseTap("1..3\nok 1\nok 2\n"), { passed: 2, failed: 1, skipped: 0 });
  assert.deepEqual(parseTap("ok 1\n"), { passed: 1, failed: 1, skipped: 0 });
  assert.deepEqual(parseTap("1..2\nok 1\nok 2\n"), { passed: 2, failed: 0, skipped: 0 });
});

test("TAP: a 1..0 or empty file, indented results, a second plan and Bail out all fail", () => {
  assert.equal(parseTap("1..0\n").failed > 0, true);
  assert.equal(parseTap("").failed > 0, true);
  assert.equal(parseTap("1..1\n  ok 1 - nested\n").failed > 0, true);
  assert.equal(parseTap("1..1\nok 1\n1..1\n").failed > 0, true);
  assert.equal(parseTap("1..1\nok 1\nBail out! database is gone\n").failed > 0, true);
  assert.equal(parseTap("1..2\nok 1\nok\n").failed > 0, true, "an unnumbered ok is not a result");
});

test("an included SQL fixture is inlined; includes cannot leave supabase/tests", () => {
  const root = mkdtempSync(join(tmpdir(), "verify-phase-"));
  try {
    mkdirSync(join(root, "supabase/tests/fixtures"), { recursive: true });
    writeFileSync(join(root, "supabase/tests/fixtures/f.sql"), "select 'fixture';");
    writeFileSync(join(root, "supabase/tests/t.sql"), "\\ir fixtures/f.sql\nselect 'body';");
    assert.equal(inlineIncludes("supabase/tests/t.sql", root), "select 'fixture';\nselect 'body';");
    writeFileSync(join(root, "supabase/tests/evil.sql"), "\\ir ../../secret.sql");
    assert.throws(() => inlineIncludes("supabase/tests/evil.sql", root), /outside supabase\/tests/);
    writeFileSync(join(root, "supabase/tests/loop.sql"), "\\ir loop.sql");
    assert.throws(() => inlineIncludes("supabase/tests/loop.sql", root), /deep/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a SQL suite checks the verified cluster before the pgTAP prelude and the file", () => {
  const root = mkdtempSync(join(tmpdir(), "verify-phase-"));
  try {
    mkdirSync(join(root, "supabase/tests"), { recursive: true });
    writeFileSync(join(root, "supabase/tests/t.sql"), "select 'body';");
    const script = sqlSuiteScript("supabase/tests/t.sql", "7000000000000000001", root);
    assert.ok(script.startsWith("DO $cluster_guard$"));
    assert.ok(script.indexOf("<> '7000000000000000001'") < script.indexOf(PGTAP_PRELUDE));
    assert.ok(script.indexOf(PGTAP_PRELUDE) < script.indexOf("select 'body';"));
    assert.throws(() => sqlSuiteScript("supabase/tests/t.sql", "", root), /cluster id must be a number/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const vitestReport = (files) => ({
  testResults: files.map(([name, statuses, status]) => ({
    name, status: status ?? (statuses.includes("failed") ? "failed" : "passed"),
    assertionResults: statuses.map((s) => ({ status: s })),
  })),
});

test("vitest: every requested path needs at least one passing test", () => {
  const root = "/repo";
  const ok = analyzeVitest(vitestReport([["/repo/src/a.test.ts", ["passed"]]]), ["src/a.test.ts"], root);
  assert.deepEqual(ok, { passed: 1, failed: 0, skipped: 0, missing: [] });
  const gap = analyzeVitest(vitestReport([["/repo/src/a.test.ts", ["passed"]]]), ["src/a.test.ts", "src/b"], root);
  assert.deepEqual(gap.missing, ["src/b"]);
  assert.equal(verdict([gap]).ok, false);
  assert.equal(analyzeVitest(vitestReport([["/repo/src/a.test.ts", ["passed", "skipped"]]]), ["src/a.test.ts"], root).skipped, 1);
  assert.equal(analyzeVitest(vitestReport([["/repo/src/a.test.ts", [], "failed"]]), ["src/a.test.ts"], root).failed, 1);
  assert.equal(analyzeVitest(vitestReport([["/repo/src/a.test.ts", ["passed"]]]), ["src/a.test.ts"], root, 1).failed, 1);
});

const playwrightReport = (tests) => ({
  suites: [{ file: "pilot-receiving.test.ts", specs: tests.map((t) => ({ file: "pilot-receiving.test.ts", tests: [t] })) }],
});

test("playwright: flaky counts as a failure; skipped and expected-failure tests do not pass", () => {
  const expected = { status: "expected", expectedStatus: "passed", projectName: "iphone" };
  assert.deepEqual(analyzePlaywright(playwrightReport([expected]), ["e2e/pilot-receiving.test.ts"], ["iphone"]),
    { passed: 1, failed: 0, skipped: 0, missing: [] });
  assert.equal(analyzePlaywright(playwrightReport([{ status: "flaky", expectedStatus: "passed" }]), ["e2e/pilot-receiving.test.ts"]).failed, 1);
  assert.equal(analyzePlaywright(playwrightReport([{ status: "unexpected", expectedStatus: "passed" }]), ["e2e/pilot-receiving.test.ts"]).failed, 1);
  assert.equal(analyzePlaywright(playwrightReport([{ status: "expected", expectedStatus: "failed" }]), ["e2e/pilot-receiving.test.ts"]).failed, 1);
  assert.equal(analyzePlaywright(playwrightReport([{ status: "skipped" }]), ["e2e/pilot-receiving.test.ts"]).skipped, 1);
});

test("playwright: a path or project that ran no passing test is reported missing", () => {
  const expected = { status: "expected", expectedStatus: "passed", projectName: "chromium" };
  const result = analyzePlaywright(playwrightReport([expected]), ["e2e/pilot-receiving.test.ts", "e2e/pilot-scope.test.ts"], ["iphone"]);
  assert.deepEqual(result.missing, ["e2e/pilot-scope.test.ts", "--project=iphone"]);
  assert.equal(verdict([result]).ok, false);
});

test("ok only with no failures, no skips, no missing path and tests in every runner", () => {
  assert.equal(verdict([{ passed: 3, failed: 0, skipped: 0 }, { passed: 47, failed: 0, skipped: 0 }]).ok, true);
  assert.equal(verdict([{ passed: 3, failed: 0, skipped: 1 }]).ok, false);
  assert.equal(verdict([{ passed: 3, failed: 1, skipped: 0 }]).ok, false);
  assert.equal(verdict([{ passed: 3, failed: 0, skipped: 0 }, { passed: 0, failed: 0, skipped: 0 }]).ok, false);
  assert.equal(verdict([{ passed: 3, failed: 0, skipped: 0, missing: ["supabase/tests/zero.sql"] }]).ok, false);
  assert.equal(verdict([]).ok, false);
});

test("the e2e run targets the bootstrapped stack with the live flag", () => {
  const env = e2eEnvironment({
    API_URL: "http://127.0.0.1:58321", DB_URL: "postgresql://postgres:postgres@127.0.0.1:58322/postgres",
    PUBLISHABLE_KEY: "pk", SERVICE_ROLE_KEY: "sk",
  }, { HOME: "/h" });
  assert.equal(env.RUN_PILOT_FRESH_LIVE_TESTS, "1");
  assert.equal(env.FAIL_ON_SKIPPED_TESTS, "1");
  assert.equal(env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:58321");
  assert.equal(env.FRESH_CANDIDATE_DB_OWNER_ROLE, "postgres");
  assert.equal(env.FRESH_CANDIDATE_DB_NAME, "postgres");
  assert.equal(env.HOME, "/h");
  assert.equal(env.TERROIR_LIVE_VERIFICATION, undefined);
});

test("the live environment carries the runner's marker and drops inherited live variables", () => {
  const status = {
    API_URL: "http://127.0.0.1:58321", DB_URL: "postgresql://postgres:postgres@127.0.0.1:58322/postgres",
    PUBLISHABLE_KEY: "pk", SERVICE_ROLE_KEY: "sk",
  };
  const env = e2eEnvironment(status, { HOME: "/h", FRESH_CANDIDATE_EXTRA: "x", TERROIR_LIVE_VERIFICATION: "old" }, "c".repeat(64));
  assert.equal(env.TERROIR_LIVE_VERIFICATION, "c".repeat(64));
  assert.equal(env.FRESH_CANDIDATE_EXTRA, undefined);
  assert.equal(env.FRESH_CANDIDATE_DB_URL, status.DB_URL);
});

test("the live environment always hands over the canonical 127.0.0.1 endpoints", () => {
  const env = e2eEnvironment({
    API_URL: "http://127.0.0.1:58321", DB_URL: "postgres://postgres:postgres@127.0.0.1:58322/postgres",
    PUBLISHABLE_KEY: "pk", SERVICE_ROLE_KEY: "sk",
  }, { HOME: "/h" }, "d".repeat(64));
  assert.equal(env.FRESH_CANDIDATE_API_URL, "http://127.0.0.1:58321");
  assert.equal(env.FRESH_CANDIDATE_DB_URL, "postgresql://postgres:postgres@127.0.0.1:58322/postgres");
});

// A virtual repository: `read` and `exists` see only these files.
const FIXTURE_FILES = {
  "src/test/fixtures/pilot-fresh.ts": "// the verified transport: fetch, SERVICE_ROLE and supabase-js live here\nexport const createPilotFreshFixture = () => 0;\n",
  "src/test/fixtures/pilot-fresh-sql.ts": "export const runOwnerSql = () => 0;\n",
  "src/adapters/agents/context/live.test-helper.ts": 'import type { PilotFreshFixture } from "@/test/fixtures/pilot-fresh";\nexport const signIn = () => 0;\n',
};
const FIXTURE = 'import { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";\n';
function admitting(files) {
  const all = { ...FIXTURE_FILES, ...files };
  const read = (path) => {
    if (!(path in all)) throw new Error(`no ${path}`);
    return all[path];
  };
  return (suite) => assertGuardedLiveSuites([suite], read, (path) => path in all);
}

test("a live suite runs only when every request goes through the shared fixture", () => {
  const guarded = {
    "src/a-live.test.ts": `import type { SupabaseClient } from "@supabase/supabase-js";\n${FIXTURE}`,
    "src/adapters/agents/context/b-live.test.ts": 'import { signIn } from "./live.test-helper";\n',
    "src/test/fixtures/c-live.test.ts": 'import { runOwnerSql } from "./pilot-fresh-sql";\nimport { createPilotFreshFixture } from "./pilot-fresh";\n',
    "src/d-live.test.ts": `${FIXTURE}import { helper } from "@/lib/x";\nimport { other } from './y.mjs';\n`,
    "src/lib/x/index.ts": "import type {\n  SupabaseClient,\n} from '@supabase/supabase-js';\nexport const helper = 1;\n",
    "src/y.mjs": "export const other = 1;\n",
  };
  const admit = admitting(guarded);
  for (const path of ["src/a-live.test.ts", "src/adapters/agents/context/b-live.test.ts", "src/test/fixtures/c-live.test.ts", "src/d-live.test.ts"]) {
    assert.doesNotThrow(() => admit(path), path);
  }
  const withheld = {
    "src/raw-live.test.ts": `import { createClient } from "@supabase/supabase-js";\n${FIXTURE}`,
    "src/legacy-live.test.ts": 'import { createClient, type SupabaseClient } from "@supabase/supabase-js";\nimport { assertLiveDbTargetIsLocal } from "@/test/live-db-target";\n',
    "src/env-only-live.test.ts": 'import { runOwnerSql } from "@/test/fixtures/pilot-fresh-sql";\n',
  };
  for (const path of Object.keys(withheld)) {
    assert.throws(() => admitting(withheld)(path), /REFUSING: .* is withheld from the stack/, path);
  }
});

test("admission fails closed: the review's three variants and their cousins are refused", () => {
  const variants = {
    // The three the PR #30 review got through.
    "src/single-quoted-live.test.ts": `${FIXTURE}import { createClient } from '@supabase/supabase-js';\n`,
    "src/dynamic-live.test.ts": `${FIXTURE}const { createClient } = await import("@supabase/supabase-js");\n`,
    "src/raw-fetch-live.test.ts": `${FIXTURE}await fetch(url, { headers: { apikey: process.env.FRESH_CANDIDATE_SERVICE_ROLE_KEY ?? "" } });\n`,
    // Cousins.
    "src/require-live.test.ts": `${FIXTURE}const { createClient } = require(\`@supabase/supabase-js\`);\n`,
    "src/mixed-type-live.test.ts": `${FIXTURE}import { type SupabaseClient, createClient } from "@supabase/supabase-js";\n`,
    "src/type-then-code-live.test.ts": `${FIXTURE}import type { SupabaseClient } from "@supabase/supabase-js"; const c = createClient();\n`,
    "src/other-package-live.test.ts": `${FIXTURE}import { PostgrestClient } from "@supabase/postgrest-js";\n`,
    "src/service-key-live.test.ts": `${FIXTURE}const key = env.FRESH_CANDIDATE_SERVICE_ROLE_KEY;\n`,
    "src/node-http-live.test.ts": `${FIXTURE}import { request } from "node:http";\n`,
    "src/bare-https-live.test.ts": `${FIXTURE}import { request } from 'https';\n`,
    "src/undici-live.test.ts": `${FIXTURE}import { request } from "undici";\n`,
    "src/xhr-live.test.ts": `${FIXTURE}new XMLHttpRequest();\n`,
    "src/socket-live.test.ts": `${FIXTURE}new WebSocket("ws://127.0.0.1:58321");\n`,
    "src/computed-live.test.ts": `${FIXTURE}const name = "@supabase/" + "supabase-js";\nawait import(name);\n`,
    "src/unresolved-live.test.ts": `${FIXTURE}import { helper } from "./missing-helper";\n`,
    "src/escape-live.test.ts": `${FIXTURE}import { helper } from "@/../../outside";\n`,
    "src/absolute-live.test.ts": `${FIXTURE}import { helper } from "/tmp/helper.mjs";\n`,
    "src/no-fixture-live.test.ts": 'import { expect } from "vitest";\n',
    "src/indirect-fixture-live.test.ts": 'import { make } from "./makes-fixture";\n',
    "src/makes-fixture.ts": FIXTURE,
    // A forbidden marker one or two local imports away.
    "src/transitive-live.test.ts": `${FIXTURE}import { call } from "./helpers/call";\n`,
    "src/helpers/call.ts": 'export { raw as call } from "@/lib/raw";\n',
    "src/lib/raw.mjs": "export const raw = (url) => globalThis.fetch(url);\n",
    "src/through-helper-live.test.ts": 'import { signIn } from "@/adapters/agents/context/live.test-helper";\nimport { x } from "./bad-helper";\n',
    "src/bad-helper.tsx": "import { createClient } from '@supabase/supabase-js';\nexport const x = createClient;\n",
  };
  const admit = admitting(variants);
  for (const path of Object.keys(variants).filter((path) => path.endsWith("-live.test.ts"))) {
    assert.throws(() => admit(path), /REFUSING: .* is withheld from the stack/, path);
  }
});

test("only the verified transport modules are exempt from the marker scan, by exact path", () => {
  assert.deepEqual([...EXEMPT_MODULES], [
    "src/test/fixtures/pilot-fresh.ts", "src/test/fixtures/pilot-fresh-guarded.ts", "src/test/fixtures/pilot-fresh-env.ts", "scripts/db/stack.mjs",
    "scripts/db/lock.mjs", "scripts/local/candidate-target.mjs", "scripts/local/live-verification.mjs",
  ]);
  // A look-alike path is scanned like any other module.
  const admit = admitting({
    "src/a-live.test.ts": `${FIXTURE}import { x } from "./test/fixtures/pilot-fresh-guarded.copy";\n`,
    "src/test/fixtures/pilot-fresh-guarded.copy.ts": "export const x = fetch;\n",
  });
  assert.throws(() => admit("src/a-live.test.ts"), /pilot-fresh-guarded\.copy\.ts uses fetch/);
});

test("the repository's live suites: the shared-fixture ones run, the legacy ones are withheld", () => {
  const runs = ["src/adapters/agents/context/agent-context-live.test.ts", "src/adapters/agents/context/agent-context-entities-live.test.ts",
    "src/adapters/agents/tools/agent-tools-live.test.ts", "src/adapters/pilot/agent/agent-viewer-live.test.ts",
    "src/lib/pilot/scope-context-bounds-live.test.ts", "src/test/fixtures/pilot-fresh-live.test.ts", "src/test/fixtures/live-journal-live.test.ts"];
  assert.doesNotThrow(() => assertGuardedLiveSuites(runs));
  for (const legacy of ["src/app/api/search/unified-search-live.test.ts", "src/domains/import/p3-live.test.ts", "src/test/fixtures/pilot-live.test.ts"]) {
    assert.throws(() => assertGuardedLiveSuites([legacy]), /withheld/, legacy);
  }
});

/** The live suites admitted on main. */
const ADMITTED_LIVE_SUITES = ["src/adapters/agents/context/agent-context-live.test.ts", "src/adapters/agents/context/agent-context-entities-live.test.ts",
  "src/adapters/agents/tools/agent-tools-live.test.ts", "src/adapters/pilot/agent/agent-viewer-live.test.ts",
  "src/lib/pilot/scope-context-bounds-live.test.ts", "src/test/fixtures/pilot-fresh-live.test.ts", "src/test/fixtures/live-journal-live.test.ts"];

/** Admission over in-memory probes read beside the real repository; returns the refusal message or "admitted". */
function refusalOverDisk(probes) {
  const disk = admission.diskRepository();
  const repo = {
    read: (path) => (path in probes ? probes[path] : disk.read(path)),
    exists: (path) => path in probes || disk.exists(path),
    linked: (path) => !(path in probes) && disk.linked(path),
  };
  return (suite) => {
    try {
      assertGuardedLiveSuites([suite], repo.read, repo.exists, repo.linked);
    } catch (error) {
      return error.message;
    }
    return "admitted";
  };
}

test("a scanned module may not import the stack or lock helpers, which reach the stack outside the shared fixture", () => {
  // The PR #39 review's probes, read beside the real repository: the fixture, stack.mjs and lock.mjs are the files on disk.
  const probes = {
    "src/test/fixtures/zz-probe-psql-live.test.ts": `import { beforeAll, expect, test } from "vitest";
import { createPilotFreshFixture } from "./pilot-fresh";
import { psql, sqlValue } from "../../../scripts/db/stack.mjs";
beforeAll(async () => { await createPilotFreshFixture(); });
test("writes outside the fixture", () => {
  psql(["-c", "update public.venues set name = 'Renamed' where id = '00000000-0000-0000-0000-000000000000'"]);
  expect(sqlValue("select count(*) from public.restaurants")).toBe("1");
});
`,
    "src/p/zz-probe-raw-live.test.ts": `import { test } from "vitest";
import { psql } from "../../scripts/db/stack.mjs";
test("no fixture", () => { psql(["-c", "update public.restaurants set name = 'reset'"]); });
`,
    "src/test/fixtures/zz-probe-lock-live.test.ts": `import { createPilotFreshFixture } from "./pilot-fresh";\nimport { take } from "./zz-probe-lock";\n`,
    "src/test/fixtures/zz-probe-lock.ts": `import { acquireStackLock } from "../../../scripts/db/lock.mjs";\nexport const take = acquireStackLock;\n`,
  };
  const refusal = refusalOverDisk(probes);
  const helper = (path, file) => new RegExp(`REFUSING: .*${path} imports scripts/db/${file} directly, which reaches the stack outside the shared fixture`);
  assert.match(refusal("src/test/fixtures/zz-probe-psql-live.test.ts"), helper("zz-probe-psql-live\\.test\\.ts", "stack\\.mjs"));
  assert.match(refusal("src/p/zz-probe-raw-live.test.ts"), helper("zz-probe-raw-live\\.test\\.ts", "stack\\.mjs"));
  assert.match(refusal("src/test/fixtures/zz-probe-lock-live.test.ts"), helper("zz-probe-lock\\.ts", "lock\\.mjs"));
  // Every live suite admitted today is still admitted: none reaches either helper except through the exempt verification record.
  for (const suite of ADMITTED_LIVE_SUITES) assert.equal(refusal(suite), "admitted", suite);
});

test("a JSX pragma is refused, in the suite or in a module it imports, in any case and either comment form", () => {
  // The PR #39 review's W1 probe: the pragma makes the JSX transform load ./rt/jsx-dev-runtime, which no import names.
  const body = 'import { test } from "vitest";\nimport { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";\nvoid <></>;\n' +
    'test("x", () => { void createPilotFreshFixture; });\n';
  const runtime = 'import { psql } from "../../../scripts/db/stack.mjs";\nexport const jsxDEV = psql;\nexport const Fragment = fetch;\n';
  const pragmas = {
    "jsx-import-source": "/** @jsxImportSource ./rt */\n",
    "line": "// @jsxImportSource ./rt\n",
    "upper": "/** @JSXIMPORTSOURCE ./rt */\n",
    "jsx": "/** @jsx h */\n",
    "jsx-frag": "/* @jsxFrag F */\n",
    "jsx-runtime": "// @jsxRuntime classic\n",
  };
  const probes = { "src/p/rt/jsx-dev-runtime.ts": runtime, "src/p/zz-probe-clean-live.test.tsx": body };
  for (const [name, pragma] of Object.entries(pragmas)) probes[`src/p/zz-probe-${name}-live.test.tsx`] = pragma + body;
  probes["src/p/zz-probe-view.tsx"] = `${pragmas["jsx-import-source"]}export const view = <></>;\n`;
  probes["src/p/zz-probe-imported-live.test.tsx"] = `import { view } from "./zz-probe-view";\n${body}`;
  const refusal = refusalOverDisk(probes);
  for (const name of Object.keys(pragmas)) {
    assert.match(refusal(`src/p/zz-probe-${name}-live.test.tsx`), /REFUSING: .*src\/p\/zz-probe-[\w-]+-live\.test\.tsx uses a JSX pragma/, name);
  }
  assert.match(refusal("src/p/zz-probe-imported-live.test.tsx"), /REFUSING: .*src\/p\/zz-probe-view\.tsx uses a JSX pragma/);
  // The same suite without the pragma is admitted: the refusal is the pragma, not the JSX.
  assert.equal(refusal("src/p/zz-probe-clean-live.test.tsx"), "admitted");
});

// The PR #54 review's W1 probe: a name that is not built in makes Vitest load the package
// vitest-environment-<name> or, failing that, <name> under the repository root, which no import names.
const ENV_BODY = 'import { test } from "vitest";\nimport { createPilotFreshFixture } from "@/test/fixtures/pilot-fresh";\n' +
  'test("x", () => { void createPilotFreshFixture; });\n';
const envRefusal = (path, name) =>
  new RegExp(`REFUSING: .*${path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} names test environment ${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, which loads a module the walk does not read`);

test("a test environment comment that names anything but a built-in environment is refused, in the suite or a module it imports", () => {
  const refused = {
    "instrumentation": ["/** @vitest-environment instrumentation */\n", "instrumentation"],
    "dot": ["/** @vitest-environment ./x */\n", "./x"],
    "dotdot": ["// @vitest-environment ../x\n", "../x"],
    "package": ["/** @vitest-environment vitest-environment-foo */\n", "vitest-environment-foo"],
    "bare-package": ["/** @vitest-environment foo */\n", "foo"],
    "jest": ["/** @jest-environment instrumentation */\n", "instrumentation"],
    "upper-tag": ["/** @VITEST-ENVIRONMENT instrumentation */\n", "instrumentation"],
    "upper-name": ["/** @vitest-environment Node */\n", "Node"],
    "line": ["// @vitest-environment instrumentation\n", "instrumentation"],
    "after-built-in": ["/**\n * @vitest-environment node\n * @vitest-environment instrumentation\n */\n", "instrumentation"],
    "skipped-first": ["// @vitest-environment ./x\n// @vitest-environment instrumentation\n", "instrumentation"],
    "next-line": ["/* @vitest-environment\n instrumentation */\n", '""'],
    "empty": ["/** @vitest-environment */\n", '""'],
    "quoted": ['/** @vitest-environment "node" */\n', '"node"'],
    "trailing": ["// @vitest-environment node extra\n", "node followed by more text on the line"],
    "suffix": ["// @vitest-environment node-x\n", "node-x"],
    "absolute": ["/** @vitest-environment /x */\n", "/x"],
    "string": ['export const tag = "@vitest-environment instrumentation";\n', 'instrumentation";'],
  };
  const probes = {};
  for (const [name, [comment]] of Object.entries(refused)) probes[`src/p/zz-probe-env-${name}-live.test.ts`] = comment + ENV_BODY;
  probes["src/p/zz-probe-env-helper.ts"] = "// @vitest-environment instrumentation\nexport const helper = 1;\n";
  probes["src/p/zz-probe-env-imported-live.test.ts"] = `import { helper } from "./zz-probe-env-helper";\nvoid helper;\n${ENV_BODY}`;
  const builtIns = ["node", "jsdom", "happy-dom", "edge-runtime"];
  for (const env of builtIns) {
    probes[`src/p/zz-probe-env-block-${env}-live.test.ts`] = `/** @vitest-environment ${env} */\n${ENV_BODY}`;
    probes[`src/p/zz-probe-env-line-${env}-live.test.ts`] = `// @vitest-environment ${env}\n${ENV_BODY}`;
    probes[`src/p/zz-probe-env-docblock-${env}-live.test.ts`] = `/**\n * @jest-environment ${env}\n */\n${ENV_BODY}`;
  }
  const refusal = refusalOverDisk(probes);
  for (const [name, [, shown]] of Object.entries(refused)) {
    const path = `src/p/zz-probe-env-${name}-live.test.ts`;
    assert.match(refusal(path), envRefusal(path, shown), name);
  }
  assert.match(refusal("src/p/zz-probe-env-imported-live.test.ts"), envRefusal("src/p/zz-probe-env-helper.ts", "instrumentation"));
  // Each built-in, in a block, a line or a docblock comment, is admitted: the refusal is the name, not the comment.
  for (const env of builtIns) {
    for (const form of ["block", "line", "docblock"]) assert.equal(refusal(`src/p/zz-probe-env-${form}-${env}-live.test.ts`), "admitted", `${form} ${env}`);
  }
});

test("a refused environment comment quotes only the name, and says when more text follows it on the line", () => {
  // The PR #63 review's N2 probe: an options comment on the same line is not part of the name.
  const probes = {
    "src/p/zz-probe-env-shared-live.test.ts": `/** @vitest-environment node */ /** @vitest-environment-options {} */\n${ENV_BODY}`,
    "src/p/zz-probe-env-glued-live.test.ts": `/** @vitest-environment node*/ x\n${ENV_BODY}`,
    "src/p/zz-probe-env-closed-live.test.ts": `/** @vitest-environment instrumentation */\n${ENV_BODY}`,
  };
  const refusal = refusalOverDisk(probes);
  const shared = refusal("src/p/zz-probe-env-shared-live.test.ts");
  assert.match(shared, envRefusal("src/p/zz-probe-env-shared-live.test.ts", "node followed by more text on the line"));
  assert.match(shared, /zz-probe-env-shared-live\.test\.ts sets test environment options/);
  assert.doesNotMatch(shared, /names test environment node \*\//);
  assert.match(refusal("src/p/zz-probe-env-glued-live.test.ts"), envRefusal("src/p/zz-probe-env-glued-live.test.ts", "node followed by more text on the line"));
  // A closing */ alone after the name is not more text.
  const closed = refusal("src/p/zz-probe-env-closed-live.test.ts");
  assert.match(closed, envRefusal("src/p/zz-probe-env-closed-live.test.ts", "instrumentation"));
  assert.doesNotMatch(closed, /followed by more text/);
});

test("a built-in name refused only for the characters around it says that only spaces and tabs may surround it", () => {
  // The PR #68 review's N1 probe: node is allowed, so "loads a module the walk does not read" would mislead.
  const spaced = {
    "nbsp": ["// @vitest-environment\u00a0node\n", "node"],
    "form-feed": ["/** @vitest-environment\fjsdom */\n", "jsdom"],
    "vertical-tab": ["// @vitest-environment \vhappy-dom\n", "happy-dom"],
    "ideographic": ["/** @vitest-environment edge-runtime\u3000*/\n", "edge-runtime"],
    "no-space": ["/** @vitest-environmentnode */\n", "node"],
  };
  const probes = {};
  for (const [name, [comment]] of Object.entries(spaced)) probes[`src/p/zz-probe-env-ws-${name}-live.test.ts`] = comment + ENV_BODY;
  const refusal = refusalOverDisk(probes);
  for (const [name, [, env]] of Object.entries(spaced)) {
    const path = `src/p/zz-probe-env-ws-${name}-live.test.ts`;
    const message = refusal(path);
    assert.match(message, new RegExp(`REFUSING: .*src/p/zz-probe-env-ws-${name}-live\\.test\\.ts names test environment ${env}, but only spaces and tabs may surround a built-in name, with at least one before it`), name);
    assert.doesNotMatch(message, /which loads a module the walk does not read/, name);
  }
});

test("a test environment options comment is refused: it can make the environment run script the walk does not read", () => {
  // Vitest hands the JSON to happy-dom or jsdom as constructor options, which can turn on script evaluation and loading.
  const options = '{ "settings": { "enableJavaScriptEvaluation": true } }';
  const probes = {
    "src/p/zz-probe-env-options-live.test.ts": `/**\n * @vitest-environment happy-dom\n * @vitest-environment-options ${options}\n */\n${ENV_BODY}`,
    "src/p/zz-probe-env-options-jest-live.test.ts": `// @JEST-environment-options {}\n${ENV_BODY}`,
  };
  const refusal = refusalOverDisk(probes);
  for (const path of Object.keys(probes)) {
    assert.match(refusal(path), /REFUSING: .*src\/p\/zz-probe-env-options[\w-]*-live\.test\.ts sets test environment options, which can make the environment load code the walk does not read/, path);
    assert.doesNotMatch(refusal(path), /names test environment -options/, path);
  }
});


// The PR #30 follow-up review's probes, kept as regressions (docs/runbooks/local-stack.md).
const HIDDEN = { "src/p/hidden-net.ts": "export const send = (url: string) => globalThis.fetch(url);\n" };
const refusedFor = (files, suite, reason) => assert.throws(() => admitting({ ...HIDDEN, ...files })(suite), reason, suite);

test("admission follows every import form to the module it loads", () => {
  const forms = {
    "src/p/nospace-live.test.ts": `${FIXTURE}import"./hidden-net";\n`,
    "src/p/midline-live.test.ts": `${FIXTURE}import { expect } from "vitest"; import "./hidden-net";\n`,
    "src/p/comment-live.test.ts": `${FIXTURE}import { send } from /* helper */ "./hidden-net";\n`,
    "src/p/reexport-live.test.ts": `${FIXTURE}export*from"./hidden-net";\n`,
    "src/p/split-live.test.ts": `${FIXTURE}import {\n  send,\n} from\n  "./hidden-net";\n`,
  };
  for (const suite of Object.keys(forms)) refusedFor(forms, suite, /hidden-net\.ts uses fetch/);
  // Following an import is not refusing it: a clean module behind the same forms is admitted.
  const clean = { "src/p/clean.ts": "export const x = 1;\n", "src/p/ok-live.test.ts": `${FIXTURE}import"./clean";\nimport { expect } from "vitest"; import "./clean";\n` };
  assert.doesNotThrow(() => admitting(clean)("src/p/ok-live.test.ts"));
});

test("admission refuses a specifier Vite could resolve to a different file", () => {
  const files = {
    "src/p/twin.ts": "export const which = 1;\n",
    "src/p/twin.mjs": "export const which = globalThis.fetch;\n",
    "src/p/order-live.test.ts": `${FIXTURE}import { which } from "./twin";\n`,
    "src/p/pkgdir/package.json": '{ "main": "./entry.mjs" }\n',
    "src/p/pkgdir/index.ts": "export const which = 1;\n",
    "src/p/pkgdir/entry.mjs": "export const which = globalThis.fetch;\n",
    "src/p/pkgdir-live.test.ts": `${FIXTURE}import { which } from "./pkgdir";\n`,
    "src/p/beside.ts": "export const which = 1;\n",
    "src/p/beside/index.mjs": "export const which = globalThis.fetch;\n",
    "src/p/beside-live.test.ts": `${FIXTURE}import { which } from "./beside";\n`,
    "src/p/query-live.test.ts": `${FIXTURE}import text from "./twin.ts?raw";\n`,
  };
  refusedFor(files, "src/p/order-live.test.ts", /\.\/twin, which resolves to more than one file \(src\/p\/twin\.mjs, src\/p\/twin\.ts\)/);
  refusedFor(files, "src/p/pkgdir-live.test.ts", /\.\/pkgdir, which is a directory with a package\.json/);
  refusedFor(files, "src/p/beside-live.test.ts", /\.\/beside, which resolves to more than one file/);
  refusedFor(files, "src/p/query-live.test.ts", /carries a query or a hash/);
});

test("admission refuses the loaders the scan cannot follow", () => {
  const loaders = {
    "src/p/actual-live.test.ts": `${FIXTURE}import { vi } from "vitest";\nawait vi.importActual("./hidden-net");\n`,
    "src/p/vi-namespace-live.test.ts": `${FIXTURE}import * as v from "vitest";\nawait v.vi.importActual("./hidden-net");\n`,
    "src/p/mock-live.test.ts": `${FIXTURE}import { vi } from "vitest";\nvi.stubGlobal("x", 1);\n`,
    "src/p/glob-live.test.ts": `${FIXTURE}const mods = import.meta.glob("./hidden-*.ts", { eager: true });\n`,
    "src/p/require-live.test.ts": `${FIXTURE}import { createRequire } from "node:module";\nconst load = createRequire(import.meta.url);\nload(["ht", "tp"].join(""));\n`,
    "src/p/builtin-live.test.ts": `${FIXTURE}const m = process.getBuiltinModule("module");\n`,
    "src/p/data-live.test.ts": `${FIXTURE}import { request } from "data:text/javascript;base64,ZXhwb3J0IHsgcmVxdWVzdCB9IGZyb20gIm5vZGU6aHR0cCI7";\n`,
    "src/p/dynamic-live.test.ts": `${FIXTURE}const name = "./hidden" + "-net";\nawait import(name);\n`,
  };
  refusedFor(loaders, "src/p/actual-live.test.ts", /imports vi from vitest.*uses importActual/);
  refusedFor(loaders, "src/p/vi-namespace-live.test.ts", /vitest/);
  refusedFor(loaders, "src/p/mock-live.test.ts", /imports vi from vitest/);
  refusedFor(loaders, "src/p/glob-live.test.ts", /uses import\.meta other than import\.meta\.url/);
  refusedFor(loaders, "src/p/require-live.test.ts", /"node:module", which is not on the live-suite package list.*createRequire/);
  refusedFor(loaders, "src/p/builtin-live.test.ts", /uses process other than to read one named environment variable/);
  refusedFor(loaders, "src/p/data-live.test.ts", /"data:text\/javascript;base64,[^"]*", which is not on the live-suite package list/);
  refusedFor(loaders, "src/p/dynamic-live.test.ts", /import\(\)/);
});

test("admission decodes escapes and refuses computed names", () => {
  const hidden = {
    "src/p/escaped-pkg-live.test.ts": `${FIXTURE}import { createClient } from "\\u0040supabase/supabase\\u002djs";\n`,
    "src/p/escaped-node-live.test.ts": `${FIXTURE}import { request } from "node\\u003ahttp";\n`,
    "src/p/escaped-fetch-live.test.ts": `${FIXTURE}const send = globalThis.f\\u0065tch;\n`,
    "src/p/escaped-key-live.test.ts": `${FIXTURE}const key = process.env.FRESH_CANDIDATE_SERVICE_ROL\\u0045_KEY;\n`,
    "src/p/computed-global-live.test.ts": `${FIXTURE}const g = globalThis as unknown as Record<string, unknown>;\nconst send = g["fe" + "tch"];\n`,
    "src/p/computed-env-live.test.ts": `${FIXTURE}const key = process.env["FRESH_CANDIDATE_SERVICE_" + "ROLE_KEY"];\n`,
    "src/p/role-name-live.test.ts": `${FIXTURE}const serviceRoleKey = "x";\n`,
    "src/p/spawn-live.test.ts": `${FIXTURE}import { execFileSync } from "node:child_process";\n`,
    "src/p/beacon-live.test.ts": `${FIXTURE}navigator.sendBeacon("http://127.0.0.1:58321/x");\n`,
  };
  refusedFor(hidden, "src/p/escaped-pkg-live.test.ts", /"@supabase\/supabase-js", which is not on the live-suite package list/);
  refusedFor(hidden, "src/p/escaped-node-live.test.ts", /"node:http", which is not on the live-suite package list/);
  refusedFor(hidden, "src/p/escaped-fetch-live.test.ts", /uses fetch/);
  refusedFor(hidden, "src/p/escaped-key-live.test.ts", /FRESH_CANDIDATE_SERVICE_ROLE_KEY that names the service-role key/);
  refusedFor(hidden, "src/p/computed-global-live.test.ts", /uses globalThis other than as globalThis\.<a listed global>/);
  refusedFor(hidden, "src/p/computed-env-live.test.ts", /uses process other than to read one named environment variable/);
  refusedFor(hidden, "src/p/role-name-live.test.ts", /service-role key/);
  refusedFor(hidden, "src/p/spawn-live.test.ts", /"node:child_process", which is not on the live-suite package list/);
  refusedFor(hidden, "src/p/beacon-live.test.ts", /navigator/);
  // The SQL runner is the one module that may start psql.
  assert.doesNotThrow(() => admitting({
    "src/test/fixtures/pilot-fresh-sql.ts": 'import { execFileSync } from "node:child_process";\nexport const runOwnerSql = () => execFileSync;\n',
    "src/test/fixtures/sql-live.test.ts": `import { runOwnerSql } from "./pilot-fresh-sql";\nimport { createPilotFreshFixture } from "./pilot-fresh";\nconst url = process.env.FRESH_CANDIDATE_DB_URL;\n`,
  })("src/test/fixtures/sql-live.test.ts"));
});

test("admission on disk: it reads what Vite reads, and refuses a symbolic link", () => {
  const root = mkdtempSync(join(tmpdir(), "live-admission-"));
  try {
    const put = (path, text) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    put("src/test/fixtures/pilot-fresh.ts", "export const createPilotFreshFixture = () => 0;\n");
    put("src/p/clean.ts", "export const x = 1;\n");
    put("src/p/twin.ts", "export const which = 1;\n");
    put("src/p/twin.mjs", "export const which = globalThis.fetch;\n");
    put("src/p/pkgdir/package.json", '{ "main": "./entry.mjs" }\n');
    put("src/p/pkgdir/index.ts", "export const which = 1;\n");
    put("src/p/pkgdir/entry.mjs", "export const which = globalThis.fetch;\n");
    put("outside/real.ts", "export const which = 1;\n");
    symlinkSync(join(root, "outside/real.ts"), join(root, "src/p/linked.ts"));
    for (const [name, specifier] of [["ok", "./clean"], ["order", "./twin"], ["pkgdir", "./pkgdir"], ["link", "./linked"]]) {
      put(`src/p/${name}-live.test.ts`, `${FIXTURE}import"${specifier}";\n`);
    }
    const repo = admission.diskRepository(root);
    const problems = (name) => admission.admissionProblems(`src/p/${name}-live.test.ts`, repo).join("; ");
    assert.equal(problems("ok"), "");
    assert.match(problems("order"), /resolves to more than one file \(src\/p\/twin\.mjs, src\/p\/twin\.ts\)/);
    assert.match(problems("pkgdir"), /is a directory with a package\.json/);
    assert.match(problems("link"), /src\/p\/linked\.ts is reached through a symbolic link/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a live run counts only the admitted files and its workers cannot build code from strings", () => {
  const root = "/repo";
  const report = vitestReport([["/repo/src/a-live.test.ts", ["passed"]], ["/repo/src/a-live.test.tsx", ["passed"]],
    ["/repo/src/x/src/a-live.test.ts", ["passed"]]]);
  assert.equal(analyzeVitest(report, ["src/a-live.test.ts"], root).failed, 0); // an ordinary run is not exact
  const live = analyzeVitest(report, ["src/a-live.test.ts"], root, 0, { exact: true });
  assert.equal(live.failed, 2);
  assert.match(live.note ?? "", /not admitted: src\/a-live\.test\.tsx, src\/x\/src\/a-live\.test\.ts/);
  assert.equal(verdict([live]).ok, false);
  assert.ok(phase.liveVitestArgs(["src/a-live.test.ts"], "/out.json").includes("--execArgv=--disallow-code-generation-from-strings"));
});

test("the live paths must select exactly the admitted suites", async () => {
  const { assertExactLiveSelection } = await import("./live-selection.mjs");
  assert.doesNotThrow(() => assertExactLiveSelection(["src/a-live.test.ts"], () => ["src/a-live.test.ts"]));
  assert.throws(() => assertExactLiveSelection(["src/a-live.test.ts"], () => ["src/a-live.test.ts", "src/a-live.test.tsx"]),
    /REFUSING: .*Vitest would also run: src\/a-live\.test\.tsx/);
  // Against Vitest itself: a positional path is a substring filter. The files sit under src because the
  // repository's own config includes only src/**; a root outside the repository would need a pnpm project of its own.
  const dir = mkdtempSync(join(REPO_ROOT, "src", "zz-live-selection-"));
  const rel = `src/${dir.split(/[\\/]/).pop()}`;
  try {
    const body = 'import { expect, test } from "vitest";\ntest("x", () => expect(1).toBe(1));\n';
    for (const path of ["a-live.test.ts", "a-live.test.tsx", `${rel}/a-live.test.ts`, "b-live.test.ts"]) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), body);
    }
    assert.throws(() => assertExactLiveSelection([`${rel}/a-live.test.ts`]),
      new RegExp(`Vitest would also run: ${rel}/a-live\\.test\\.tsx, ${rel}/${rel}/a-live\\.test\\.ts`));
    assert.doesNotThrow(() => assertExactLiveSelection([`${rel}/b-live.test.ts`]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("run() refuses an argument list that is not an array and a timeout past the ceiling before any child starts", () => {
  // A command that does not exist: without the check, each call would reach spawnSync and end in ENOENT, not throw.
  const missing = "verify-phase-no-such-command";
  assert.throws(() => phase.run(missing, { input: "x" }, {}), /run\(\) refuses verify-phase-no-such-command arguments that are not an array/);
  for (const timeout of [0, -1, 1.5, phase.RUN_TIMEOUT_MS + 1, 10 ** 12, Number.POSITIVE_INFINITY, "60000"]) {
    assert.throws(() => phase.run(missing, [], {}, timeout), /run\(\) refuses timeout .*: a run needs a whole number of ms from 1 to 900000/, String(timeout));
  }
});

// ---- The browser run (browser-run.mjs) ----

const SCOPE = "e2e/pilot-scope.test.ts";
const browserReport = (statuses, file = "pilot-scope.test.ts") => ({
  suites: [{ file, specs: statuses.map((status) => ({ file, tests: [{ status, expectedStatus: "passed", projectName: "" }] })) }],
});

test("a browser run with a skipped, flaky, failed or zero test, or a file nobody named, is not ok", () => {
  const judge = (report, exit = 0) => verdict([analyzePlaywright(report, [SCOPE], [], exit)]);
  assert.equal(judge(browserReport(["expected"])).ok, true);
  for (const status of ["skipped", "flaky", "unexpected"]) assert.equal(judge(browserReport(["expected", status])).ok, false, status);
  assert.equal(judge(browserReport([])).ok, false);
  assert.equal(judge({ suites: [] }).ok, false);
  assert.equal(judge(browserReport(["expected"]), 1).ok, false, "a non-zero exit");
  const extra = analyzePlaywright({ suites: [...browserReport(["expected"]).suites, ...browserReport(["expected"], "pour-flow.test.ts").suites] }, [SCOPE]);
  assert.equal(verdict([extra]).ok, false);
  assert.match(extra.note, /not named: e2e\/pour-flow\.test\.ts/);
});

const CLUSTER = "7000000000000000001";
function stackFixture(change = () => {}) {
  const network = { id: "net-1" };
  const volumeObject = { Name: DB_VOLUME, Driver: "local", Options: null, Labels: { "com.supabase.cli.project": CANDIDATE.project } };
  const objects = {};
  const containers = {};
  for (const { name, port, host, hostPort, volume } of OWNED_ENDPOINTS) {
    objects[name] = {
      Id: `${name}-id`, State: { Running: true, StartedAt: "2026-01-01T00:00:00Z" },
      Config: { Labels: { "com.supabase.cli.project": CANDIDATE.project } },
      NetworkSettings: { Networks: { [NETWORK]: { NetworkID: network.id } }, Ports: { [port]: [{ HostIp: host, HostPort: hostPort }] } },
      ...(volume ? { Mounts: [{ Destination: DATA_DIRECTORY, Type: "volume", Name: volume }] } : {}),
    };
    containers[name] = { id: `${name}-id`, startedAt: "2026-01-01T00:00:00Z", ...(volume ? { volume } : {}) };
  }
  const cluster = { inside: CLUSTER, url: CLUSTER };
  change({ objects, network, cluster });
  return () => assertStackUnchanged({ networkId: "net-1", containers }, CLUSTER, {
    log: () => {}, networkId: () => network.id, inspect: (name, kind) => (kind === "volume" ? volumeObject : objects[name] ?? null),
    read: { container: () => `${cluster.inside}|${DATA_DIRECTORY}`, url: () => cluster.url },
  });
}

test("a stack that changed during a browser run fails it: recreated, restarted, another network or another cluster", () => {
  const passed = () => ({ runner: "playwright", passed: 6, failed: 0, skipped: 0, missing: [] });
  const judge = (check) => {
    const result = passed();
    const printed = [];
    const same = failOnStackChange(result, check, (line) => printed.push(line));
    return { same, ok: verdict([result]).ok, note: result.note, printed: printed.join("\n") };
  };
  assert.deepEqual(judge(stackFixture()), { same: true, ok: true, note: undefined, printed: "" });
  const [db, kong] = OWNED_ENDPOINTS.map((endpoint) => endpoint.name);
  const changes = {
    "another id": [({ objects }) => { objects[db].Id = "other"; }, /has another id than before/],
    "a restart": [({ objects }) => { objects[kong].State.StartedAt = "2026-01-01T00:05:00Z"; }, /has another startedAt than before/],
    "a stopped container": [({ objects }) => { objects[kong].State.Running = false; }, /is not this project's container/],
    "another network": [({ network }) => { network.id = "net-2"; }, /its network was recreated/],
    "another cluster": [({ cluster }) => { cluster.inside = cluster.url = "7000000000000000002"; }, /another cluster than before/],
    "a split target": [({ cluster }) => { cluster.url = "7000000000000000002"; }, /another cluster than the project's/],
  };
  for (const [name, [change, message]] of Object.entries(changes)) {
    const got = judge(stackFixture(change));
    assert.deepEqual([got.same, got.ok, got.note], [false, false, "the stack changed during the run"], name);
    assert.match(got.printed, message, name);
  }
  // A run that already failed has no result to mark; the change is still printed.
  const lines = [];
  assert.equal(failOnStackChange(undefined, stackFixture(changes["another id"][0]), (line) => lines.push(line)), false);
  assert.match(lines.join("\n"), /changed during the run/);
});

test("the browser run needs the app port free before it and after it", async () => {
  const base = { paths: [SCOPE], projects: [], env: {}, out: tmpdir() };
  let started = 0;
  const supervise = async () => { started += 1; return 0; };
  await assert.rejects(runPlaywright({ ...base, supervise, portHeld: async () => "EADDRINUSE" }), /REFUSING: 127\.0\.0\.1:3140 is already in use \(EADDRINUSE\)/);
  assert.equal(started, 0);
  const states = [null, "EADDRINUSE"];
  await assert.rejects(runPlaywright({ ...base, supervise, portHeld: async () => states.shift() }), /still in use after the browser run/);
  assert.equal(started, 1);
  const failing = async () => { throw new Error("interrupted: the browser run timed out"); };
  const after = [null, "EADDRINUSE"];
  await assert.rejects(runPlaywright({ ...base, supervise: failing, portHeld: async () => after.shift() }), /timed out; and 127\.0\.0\.1:3140 is still in use/);
  await assert.rejects(runPlaywright({ ...base, paths: ["e2e/pour-flow.test.ts"], supervise, portHeld: async () => null }), /not an admitted browser spec/);
  // A run that wrote no report is one failure, never zero tests.
  const none = await runPlaywright({ ...base, out: join(tmpdir(), "verify-phase-no-such-dir"), supervise, portHeld: async () => null });
  assert.equal(verdict([none]).ok, false);
});

test("a port that frees up while it is asked again counts as free", async () => {
  let asked = 0;
  const probe = async () => { asked += 1; if (asked < 3) throw Object.assign(new Error("busy"), { code: "EADDRINUSE" }); };
  assert.equal(await appPortHeld({ probe }), null);
  assert.equal(asked, 3);
  assert.equal(await appPortHeld({ within: 0, probe: async () => { throw Object.assign(new Error("busy"), { code: "EADDRINUSE" }); } }), "EADDRINUSE");
});

/** A child that starts its own server-like process in another process group, as Playwright starts a web server. */
const PARENT = (onInt) => `
  const { spawn } = require("node:child_process");
  const server = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
  process.on("SIGINT", () => { ${onInt} });
  console.log(server.pid);
  setInterval(() => {}, 1000);`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
async function gone(pid) {
  for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
  return !alive(pid);
}

/** Runs PARENT under the supervisor with its output in a file, so the test can read the server's pid. */
async function supervised(onInt, options, afterStart = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), "verify-phase-"));
  const file = join(dir, "out");
  const fd = openSync(file, "w");
  try {
    const run = superviseChild(process.execPath, ["-e", PARENT(onInt)], { env: process.env, log: () => {}, stdio: ["ignore", fd, "ignore"], ...options });
    const outcome = run.then((status) => ({ status }), (error) => ({ error: error.message }));
    let pid = 0;
    for (let i = 0; i < 400 && !pid; i += 1) {
      await new Promise((resolve) => { setTimeout(resolve, 25); });
      pid = Number(readFileSync(file, "utf8").trim());
    }
    assert.ok(pid > 0 && alive(pid), "the detached process started");
    afterStart();
    return { ...await outcome, serverGone: await gone(pid) };
  } finally {
    closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a stopped run is asked to clean up first, and what it leaves behind is killed", async () => {
  const controller = new AbortController();
  const stopped = await supervised("process.exit(0)", { grace: 15_000, signal: controller.signal }, () => controller.abort("SIGTERM"));
  assert.deepEqual(stopped, { error: "interrupted: the browser run was stopped by SIGTERM", serverGone: true });
});

test("a run that times out and ignores the request is killed, with the detached process it started", async () => {
  const hung = await supervised("", { timeout: 6_000, grace: 200 });
  assert.deepEqual(hung, { error: "interrupted: the browser run timed out after 6000 ms", serverGone: true });
});

test("the supervisor returns the exit status, refuses an unbounded timeout and a run stopped before it began", async () => {
  const env = process.env;
  assert.equal(await superviseChild(process.execPath, ["-e", "process.exit(3)"], { env, log: () => {} }), 3);
  for (const timeout of [0, 900_001, Infinity, "5"]) {
    await assert.rejects(superviseChild(process.execPath, ["-e", ""], { env, timeout }), /refuses timeout/, String(timeout));
  }
  await assert.rejects(superviseChild(process.execPath, ["-e", ""], { env, signal: AbortSignal.abort("SIGINT") }), /stopped by SIGINT before the browser run started/);
  await assert.rejects(superviseChild("/no/such/command", [], { env, log: () => {} }), /could not start/);
});

test("the tree keeps an orphaned group, and never takes a stranger that reused a pid", () => {
  const row = (pid, ppid, pgid, started = "Mon 1") => ({ pid, ppid, pgid, started });
  const tables = [
    [row(10, 1, 10), row(11, 10, 11), row(12, 11, 11), row(90, 1, 90)],
    // The root and the group leader are gone; the server is reparented but keeps its group.
    [row(12, 1, 11), row(13, 1, 11), row(90, 1, 90)],
    // Every remembered pid now belongs to someone else.
    [row(10, 1, 10, "Tue 2"), row(11, 1, 11, "Tue 2"), row(14, 11, 11, "Tue 2")],
  ];
  const tree = trackTree(10, () => tables.shift());
  assert.deepEqual(tree.sample(), [10, 11, 12]);
  assert.deepEqual(tree.sample(), [12, 13]);
  assert.deepEqual(tree.sample(), []);
});

test("the first stop signal is held as an abort with its exit code; the handlers go with release", () => {
  const target = new EventEmitter();
  const held = holdSignals(target);
  assert.equal(held.exitCode(), 1);
  target.emit("SIGTERM");
  target.emit("SIGINT");
  assert.equal(held.signal.reason, "SIGTERM");
  assert.equal(held.exitCode(), 143);
  held.release();
  assert.equal(target.listenerCount("SIGTERM") + target.listenerCount("SIGINT") + target.listenerCount("SIGHUP"), 0);
});
