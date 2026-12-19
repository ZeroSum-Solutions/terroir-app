// node --test scripts/local/verify-phase.test.mjs — pure checks; no stack needed.
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  PGTAP_PRELUDE, analyzePlaywright, assertGuardedLiveSuites, analyzeVitest, assertPathsExist, classify, e2eEnvironment, inlineIncludes, parseTap,
  sqlSuiteScript, verdict,
} from "./verify-phase.mjs";
import { EXEMPT_MODULES } from "./live-suite-admission.mjs";

test("paths go to their runners; --project needs an e2e path, and every e2e path is withheld", () => {
  const groups = classify(["supabase/tests/x.test.sql", "src/app/api/pilot/receiving"]);
  assert.deepEqual(groups, {
    e2e: [], sql: ["supabase/tests/x.test.sql"], live: [], unit: ["src/app/api/pilot/receiving"], projects: [],
  });
  assert.throws(() => classify([]), /usage/);
  assert.throws(() => classify(["src/x", "--project=iphone"]), /no e2e path/);
  // The app server and browser of an e2e run bypass the per-request checks: refused before any lock.
  for (const e2e of [["e2e/pilot-receiving.test.ts"], ["e2e/pilot-receiving.test.ts", "--project=iphone"], ["src/x", "e2e/pilot-scope.test.ts"]]) {
    assert.throws(() => classify(e2e), /REFUSING: e2e\/.* is an e2e file\. E2e runs are withheld/, e2e.join(" "));
  }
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

