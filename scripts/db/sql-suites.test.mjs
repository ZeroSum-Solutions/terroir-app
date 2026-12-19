// node --test scripts/db/sql-suites.test.mjs — pure checks; no Docker, no database.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  FORWARD_SQL_SUITES, FORWARD_SUITE_HEADER, auditSqlSuiteInventory, failedTapLines, forwardSuiteScript, sqlStatements,
} from "./sql-suites.mjs";

const CLUSTER = "7000000000000000001";

/** Runs `check` against a throwaway repository root holding the given supabase/tests files. */
function withSuites(files, check) {
  const root = mkdtempSync(join(tmpdir(), "sql-suites-"));
  try {
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    return check(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const suite = (body) => `-- synthetic suite\n${FORWARD_SUITE_HEADER}\nselect plan(1);\n${body}\nselect * from finish();\n`;

test("the runner's script for a forward suite opens one transaction and ends in ROLLBACK", () => {
  withSuites({ "supabase/tests/f.sql": suite("select ok(true, 'body');") }, (root) => {
    const script = forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root);
    assert.ok(script.startsWith("DO $cluster_guard$"), "the cluster check comes first");
    assert.match(script.trimEnd(), /\nROLLBACK;$/, "the script ends in ROLLBACK");
    const control = sqlStatements(script).filter((s) => s.control).map((s) => s.keyword);
    assert.deepEqual(control, ["begin", "rollback"], "exactly one BEGIN and one ROLLBACK, both from the runner");
    const begin = script.indexOf("\nBEGIN;\n");
    assert.ok(begin > script.indexOf("<> '7000000000000000001'"));
    assert.ok(begin < script.indexOf("select ok(true, 'body');"));
    assert.ok(script.indexOf("select * from finish();") < script.lastIndexOf("ROLLBACK;"));
  });
});

const REFUSED = [
  "begin;", "BEGIN WORK;", "start transaction;", "commit;", "Commit ;", "end;", "end transaction;", "rollback;",
  "abort;", "savepoint s1;", "release savepoint s1;", "release s1;", "rollback to savepoint s1;",
  "prepare transaction 'x';", "commit prepared 'x';", "/* lead */ commit;", "select 1;\n  -- note\n  COMMIT\n;",
  "\\c postgres", "\\set AUTOCOMMIT on", "\\gexec", "\\! true",
];

test("a forward suite with its own transaction control or psql meta-command is refused before the run", () => {
  for (const statement of REFUSED) {
    withSuites({ "supabase/tests/f.sql": suite(statement) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root),
        /REFUSING: supabase\/tests\/f\.sql/, `not refused: ${JSON.stringify(statement)}`);
    });
  }
});

test("transaction control inside an included fixture is refused too", () => {
  withSuites({
    "supabase/tests/f.sql": suite("\\ir fixtures/fx.sql"),
    "supabase/tests/fixtures/fx.sql": "insert into t values (1);\ncommit;\n",
  }, (root) => {
    assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: .*commit/);
  });
});

test("plpgsql bodies, strings, identifiers and comments are not transaction control", () => {
  const body = [
    "do $do$ begin perform 1; end $do$;",
    "create function pg_temp.f() returns trigger language plpgsql as $$\nbegin\n if true then null; end if;\n return new;\nend $$;",
    "create function pg_temp.g() returns int language plpgsql as $outer$ begin return (select $inner$ commit; $inner$::text <> ''); end $outer$;",
    "select throws_ok($$DO $x$ BEGIN DELETE FROM t; END $x$;$$, '23503', NULL, 'nested dollar quote');",
    "select 'begin; commit; rollback;' as s, E'it\\'s; end;' as e, \"end\" from (select 1 as \"end\") q;",
    "-- rollback;",
    "/* commit; /* nested */ end; */ select 1;",
    "create temporary table t9 (x int) on commit drop;",
    "select $1::text from (select 1) q where false;",
  ].join("\n");
  withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
    assert.doesNotThrow(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root));
  });
});

test("a forward suite without the transaction probe is refused", () => {
  withSuites({ "supabase/tests/f.sql": "select plan(1);\nselect ok(true);\nselect * from finish();\n" }, (root) => {
    assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: .*transaction probe/);
  });
});

test("an unterminated quote or comment is refused rather than guessed", () => {
  for (const tail of ["select 'open;", "select $q$ open;", "/* open"]) {
    withSuites({ "supabase/tests/f.sql": suite(tail) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: .*unterminated/);
    });
  }
});

test("every listed forward suite passes the preflight and is wrapped by the runner", () => {
  for (const path of FORWARD_SQL_SUITES) {
    const script = forwardSuiteScript(path, CLUSTER);
    assert.match(script.trimEnd(), /\nROLLBACK;$/, path);
  }
});

test("the transaction probe stops an unwrapped run and keeps psql from committing", () => {
  const lines = FORWARD_SUITE_HEADER.split("\n");
  assert.equal(lines[0], "\\set AUTOCOMMIT off");
  assert.match(lines[1], /^set local terroir\.forward_suite = 'on';$/);
  assert.match(lines[2], /current_setting\('terroir\.forward_suite', true\) is distinct from 'on'/);
  assert.match(lines[2], /raise exception 'FORWARD_SUITE_OUTSIDE_TRANSACTION'/);
});

test("FORWARD_SQL_SUITES still classifies every file under supabase/tests (fail closed)", () => {
  const audit = auditSqlSuiteInventory();
  assert.deepEqual(audit.missing, []);
  assert.deepEqual(audit.unclassified, []);
  withSuites({ "supabase/tests/new_suite.sql": suite("select ok(true);") }, (root) => {
    const stray = auditSqlSuiteInventory(root);
    assert.deepEqual(stray.unclassified, ["supabase/tests/new_suite.sql"]);
    assert.ok(stray.missing.includes(FORWARD_SQL_SUITES[0]));
  });
});

test("failing TAP lines and their diagnostics are reported", () => {
  const tap = ["1..3", "ok 1 - a", "not ok 2 - b", "# Failed test 2: \"b\"", "#         have: 4", "#         want: 3", "ok 3 - c", "# Looks like you failed 1 test of 3"].join("\n");
  assert.deepEqual(failedTapLines(tap), ["not ok 2 - b", "# Failed test 2: \"b\"", "#         have: 4", "#         want: 3"]);
  assert.deepEqual(failedTapLines("1..1\nok 1 - a\n"), []);
});
