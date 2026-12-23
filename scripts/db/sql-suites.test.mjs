// node --test scripts/db/sql-suites.test.mjs — pure checks; no Docker, no database.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  FORWARD_SQL_SUITES, FORWARD_SUITE_HEADER, auditSqlSuiteInventory, failedTapLines, forwardSuiteScript, sqlStatements,
} from "./sql-suites.mjs";
import * as runner from "./sql-suites.mjs";
import { forwardMigrations } from "./migrations.mjs";
import { LEGACY_HISTORY_FLAG, expectedHistory } from "./stack.mjs";
import { REPO_ROOT } from "../local/candidate-target.mjs";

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

// Each body holds a COMMIT that psql sends as its own statement. The preflight sees it in
// these ordinary shapes; the runner's marker check is the boundary for any shape it misses.
const LONG_TAG = "t".repeat(79);
const HIDDEN_COMMIT = {
  "non-ASCII dollar tag": "select $é$'$é$;\ncommit;\nselect $é$'$é$;",
  "79-character ASCII dollar tag": `select $${LONG_TAG}$'$${LONG_TAG}$;\ncommit;\nselect $${LONG_TAG}$'$${LONG_TAG}$;`,
  "300-character dollar tag": `select $${"u".repeat(300)}$'$${"u".repeat(300)}$;\ncommit;\nselect $${"u".repeat(300)}$'$${"u".repeat(300)}$;`,
  "dollar sign inside a non-ASCII identifier": "select 1 as é$x$;\ncommit;\nselect 1 as é$x$;",
  "string after an identifier that ends in e": "select éE'\\';\ncommit;\nselect 'x';--'",
};

// psql ends a -- comment at a carriage return; the split refuses that rather than read past it.
test("the statement split refuses a -- comment that a carriage return ends", () => {
  assert.throws(() => sqlStatements("select 1; -- a\r'\ncommit; --'\n"), /a carriage return ends a -- comment/);
});

// psql 15 and later read 1.e as number junk, so a plain string follows and the commit is seen.
test("the statement split reads a string after a number that ends in a dot as plain", () => {
  assert.deepEqual(sqlStatements("select 1.e'\\'; commit; --';\n").map((s) => [s.keyword, s.control]), [["select", false], ["commit", true]]);
  assert.deepEqual(sqlStatements("select 1..e'\\'; commit; --';\n").map((s) => s.keyword), ["select"]);
});

// The split's own number tokens decide where a word is number junk: 1e+5 then .e'' is an E'' string.
test("the statement split reads a word after a number token as junk and nowhere else", () => {
  assert.deepEqual(sqlStatements("select 1e+51.e'\\'; commit; --';\n").map((s) => s.keyword), ["select"]);
  assert.deepEqual(sqlStatements("select x.1.e'\\'; commit; --';\n").map((s) => s.keyword), ["select", "commit"]);
});

for (const [name, body] of Object.entries(HIDDEN_COMMIT)) {
  test(`the preflight splits out the COMMIT (${name})`, () => {
    assert.deepEqual(sqlStatements(body).map((s) => s.keyword), ["select", "commit", "select"]);
  });
  test(`a suite whose COMMIT hides behind a ${name} is refused`, () => {
    withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: .*transaction control/, "not refused");
    });
  });
}

const UNREADABLE = {
  "psql variable interpolation": "select :foo;",
  "quoted psql variable interpolation": "select :'foo';",
  "a change to how psql reads strings": "set standard_conforming_strings = off;",
  "the same change through set_config": "select set_config('standard_conforming_strings', 'off', true);",
  "a client encoding change": "set client_encoding = 'SJIS';",
  "set names": "SET NAMES 'SJIS';",
  "a second session through dblink": "select dblink_exec('dbname=postgres', 'insert into t values (1)');",
  "a foreign server": "create extension postgres_fdw;",
  "copy to a program": "copy (select 1) to program 'true';",
};

test("a forward suite that changes how the file is read, or opens a second session, is refused", () => {
  for (const [name, statement] of Object.entries(UNREADABLE)) {
    withSuites({ "supabase/tests/f.sql": suite(statement) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: supabase\/tests\/f\.sql/, `not refused: ${name}`);
    });
  }
});

test("ordinary SQL that is not transaction control is accepted", () => {
  const body = [
    "select 1::text, a[1:2] from (select array[1,2,3] as a) q;",
    "select x'1f', b'01', n'x', U&'d\\0061t', 'it''s; commit;', 'a',\n  'b', 'c' -- note\n;",
    "select 1 as é$x$, 1 as ab$c$;",
    "select $é$ commit; $é$;",
    "select 1.5e3, .5, 1_000;",
    "select 1e-3, 2E+10, 0x1F, 1 as e1, 1 - -1, $1 from (select 1) q where false;",
  ].join("\n");
  withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
    assert.doesNotThrow(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root));
  });
});

test("the runner checks, before its ROLLBACK, that the suite left its transaction open", () => {
  withSuites({ "supabase/tests/f.sql": suite("select ok(true, 'body');") }, (root) => {
    const script = forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root);
    const marker = /\nBEGIN;\nset local terroir\.forward_runner = '([0-9a-f]{32})';\n/.exec(script);
    assert.ok(marker, "the runner marks its own transaction right after BEGIN");
    const check = script.lastIndexOf("FORWARD_SUITE_LEFT_RUNNER_TRANSACTION");
    assert.ok(check > script.indexOf("select * from finish();"), "the check runs after the suite");
    assert.ok(check < script.lastIndexOf("ROLLBACK;"), "and before the ROLLBACK");
    assert.ok(script.slice(script.indexOf("select * from finish();")).includes(`is distinct from '${marker[1]}'`));
    const again = forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root);
    assert.notEqual(/forward_runner = '([0-9a-f]{32})'/.exec(again)[1], marker[1], "a fresh marker per run");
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

// Plain file rules, checked on the bytes of each suite and of every file it includes, before
// the lock. They close the shapes a hand-written scanner reads differently from psql (review B2).
const PLAIN_RULES = {
  "a carriage return that ends a -- comment before a COMMIT": ["select 1;\n-- note\rcommit;\nselect 2;", /carriage return/],
  "a carriage return line ending": ["select 1;\r\nselect 2;", /carriage return/],
  "an E'' string continued on the next line": ["select E'a'\n'\\'';\ncommit;\nselect 'x';\n-- '", /string continuation/],
  "a string continued on the next line": ["select 'a'\n  'b';", /string continuation/],
  "a string continued after a -- comment": ["select 'a' -- note\n'b';", /string continuation/],
  "a string continued across a comment line": ["select U&'a'\n-- note\n\t'b';", /string continuation/],
};

for (const [name, [body, reason]] of Object.entries(PLAIN_RULES)) {
  test(`a forward suite with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), new RegExp(`REFUSING: supabase/tests/f\\.sql .*${reason.source}`));
    });
  });
  test(`an included fixture with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite("\\ir fixtures/fx.sql"), "supabase/tests/fixtures/fx.sql": `${body}\n` }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), new RegExp(`REFUSING: supabase/tests/f\\.sql .*fixtures/fx\\.sql.*${reason.source}`));
    });
  });
}

test("a forward suite or included fixture that is not valid UTF-8 is refused before the run", () => {
  const latin1 = Buffer.concat([Buffer.from(suite("select 'caf")), Buffer.from([0xe9]), Buffer.from("';\n")]);
  withSuites({ "supabase/tests/f.sql": latin1 }, (root) => {
    assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: supabase\/tests\/f\.sql .*not valid UTF-8/);
  });
  withSuites({
    "supabase/tests/f.sql": suite("\\ir fixtures/fx.sql"),
    "supabase/tests/fixtures/fx.sql": Buffer.from([0x73, 0x65, 0x6c, 0x65, 0x63, 0x74, 0x20, 0xc3, 0x28, 0x3b, 0x0a]),
  }, (root) => {
    assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: .*fixtures\/fx\.sql.*not valid UTF-8/);
  });
});

test("forward suites run in a psql whose client encoding is pinned to UTF8", () => {
  const calls = [];
  const spawn = (command, args, options) => { calls.push({ command, args, options }); return { status: 0, stdout: "ok\n", stderr: "" }; };
  const run = runner.forwardPsql(spawn);
  assert.equal(run(["-At", "-f", "-"], "select 1;", "a".repeat(64)), "ok");
  const [{ command, args, options }] = calls;
  assert.equal(command, "docker");
  const id = args.indexOf("a".repeat(64));
  assert.deepEqual(args.slice(0, id), ["exec", "-i", "-e", "PGCLIENTENCODING=UTF8"], "the container's psql gets PGCLIENTENCODING=UTF8");
  assert.deepEqual(args.slice(id + 1), ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "postgres", "-At", "-f", "-"]);
  assert.equal(options.input, "select 1;");
  const failing = runner.forwardPsql(() => ({ status: 3, stdout: "not ok 1\n", stderr: "boom" }));
  assert.throws(() => failing([], "", "a".repeat(64)), (error) => /psql failed \(exit 3\): boom/.test(error.message) && error.stdout === "not ok 1\n");
  const source = readFileSync(new URL("./sql-suites.mjs", import.meta.url), "utf8");
  assert.match(source, /checkedStack\(stack, history, forwardPsql\(\)\)/, "the forward runner sends its suites through it");
});

// psql reads the inlined script, so a string continued across an `\ir` boundary is a continuation too.
const ACROSS_INCLUDE = {
  "an E'' string continued into an included fixture": ["select E'a'\n\\ir fixtures/fx.sql", "'\\'';\ncommit;\nselect 'x';\n-- '\n"],
  "a string continued into an included fixture": ["select 'a'\n\\ir fixtures/fx.sql", "  'b';\n"],
};

for (const [name, [body, fixture]] of Object.entries(ACROSS_INCLUDE)) {
  test(`a forward suite with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite(body), "supabase/tests/fixtures/fx.sql": fixture }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: supabase\/tests\/f\.sql .*string continuation/);
    });
  });
}

// Corners where psql reads a number differently from the check (review of #47, W1 and W2). In each
// body psql runs the `\!` line as a meta-command; the check, without the number rules, reads it as
// a comment or as part of a dollar-quoted body. They are refused as malformed numbers.
const NUMBER_CORNERS = {
  "an exponent marker with no digits before a -- (W1)": ["select 1e--\\! true\nselect 1;", /malformed number/],
  "an exponent sign followed by a non-digit (W1)": ["select 1e+x;", /malformed number/],
  "a dollar tag right after a number with an underscore (W2)": ["select 1_$a$ \\r\n\\! true\nselect $a$\n-- $a$;", /dollar sign right after a number/],
  "a dollar tag right after a number": ["select 1$a$'$a$;\ncommit;\nselect 1$a$'$a$;", /dollar sign right after a number/],
  "a dollar tag right after a parameter": ["select $1$a$'$a$;\ncommit;\nselect $1$a$'$a$;", /dollar sign right after a number/],
};

for (const [name, [body, reason]] of Object.entries(NUMBER_CORNERS)) {
  test(`a forward suite with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), new RegExp(`REFUSING: supabase/tests/f\\.sql .*${reason.source}`));
    });
  });
}

// psql's line reader drops the rest of a line after a NUL byte and joins the next line to it (W3).
const CONTROL_BYTES = {
  "a NUL byte (W3)": "select 'x' \0 '\n\\! true\n\0 '\n;",
  "a form feed": "select 1;\fselect 2;",
  "a DEL byte": "select 1;\x7f",
};

for (const [name, body] of Object.entries(CONTROL_BYTES)) {
  test(`a forward suite with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite(body) }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: supabase\/tests\/f\.sql .*control byte/);
    });
  });
  test(`an included fixture with ${name} is refused before the run`, () => {
    withSuites({ "supabase/tests/f.sql": suite("\\ir fixtures/fx.sql"), "supabase/tests/fixtures/fx.sql": `${body}\n` }, (root) => {
      assert.throws(() => forwardSuiteScript("supabase/tests/f.sql", CLUSTER, root), /REFUSING: supabase\/tests\/f\.sql .*fixtures\/fx\.sql.*control byte/);
    });
  });
}

test("the runner takes one mode; only forward and rollback take --allow-legacy-history", () => {
  const { parseArgs } = runner;
  assert.deepEqual(parseArgs(["forward"]), { mode: "forward", allowLegacy: false });
  assert.deepEqual(parseArgs(["forward", "--allow-legacy-history"]), { mode: "forward", allowLegacy: true });
  assert.deepEqual(parseArgs(["--allow-legacy-history", "rollback"]), { mode: "rollback", allowLegacy: true });
  for (const argv of [
    [], ["other"], ["forward", "rollback"], ["forward", "--allow-legacy"], ["--allow-legacy-history"],
    ["concurrency", "--allow-legacy-history"], ["inventory", "--allow-legacy-history"],
  ]) assert.throws(() => parseArgs(argv), /usage: /, argv.join(" "));
});

test("rollback takes one version of its list, and sends down, seed, up and check in that order", () => {
  const { ROLLBACK_ROUNDTRIP_MIGRATIONS: pairs, parseArgs, rollbackRoundtripScript } = runner;
  assert.deepEqual(parseArgs(["rollback", "0182"]), { mode: "rollback", allowLegacy: false, only: "0182" });
  for (const argv of [["rollback", "0001"], ["rollback", "018"], ["rollback", "0179", "0182"], ["forward", "0182"], ["inventory", "0182"]]) {
    assert.throws(() => parseArgs(argv), /usage: /, argv.join(" "));
  }
  const pair = pairs.find(({ name }) => name.startsWith("0182_"));
  const script = rollbackRoundtripScript(CLUSTER, [pair]);
  const at = [pair.down, pair.seed, pair.up, pair.check].map((file) => script.indexOf(readFileSync(join(REPO_ROOT, file), "utf8")));
  assert.ok(at[0] > 0 && at.every((place, index) => index === 0 || place > at[index - 1]), at.join(" "));
  const control = sqlStatements(script).filter((statement) => statement.control).map((statement) => statement.keyword);
  assert.deepEqual(control, ["begin", "rollback"], "only the runner's BEGIN and ROLLBACK");
  assert.ok(script.startsWith("BEGIN;") && script.endsWith("ROLLBACK;"));
});

test("forward and rollback refuse a history without file text before any suite, and take it only with the flag", () => {
  const rows = expectedHistory(forwardMigrations(join(REPO_ROOT, "supabase/migrations")));
  const legacy = JSON.stringify(rows.map(([version, name]) => [version, name, null, null]));
  const run = (argv, history) => {
    const events = [];
    const printed = [];
    const stack = {
      lock: () => { events.push("lock"); return () => { events.push("release"); }; },
      status: () => {}, network: () => "net-1", inspect: () => ({}), confirm: () => CLUSTER, query: () => () => history,
      readers: () => ({ sql: () => { events.push("suite"); return "1..1\nok 1 - x"; } }),
    };
    const { log } = console;
    // main() refuses what the test runner adds to the environment candidate-env.sh passes.
    const env = process.env;
    process.env = Object.fromEntries(["HOME", "PATH", "PWD", "TMPDIR", "LANG", "CI"].flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])));
    console.log = (line) => { printed.push(String(line)); };
    try { runner.main(argv, stack); } catch (error) { return { error: error.message, events, printed: "" }; } finally { console.log = log; process.env = env; }
    return { error: null, events, printed: printed.join("\n") };
  };
  for (const mode of ["forward", "rollback"]) {
    const refused = run([mode], legacy);
    assert.match(refused.error ?? "", /recorded no file text/, mode);
    assert.deepEqual(refused.events, ["lock", "release"], mode);
    const opted = run([mode, LEGACY_HISTORY_FLAG], legacy);
    assert.equal(opted.error, null, mode);
    assert.match(opted.printed, /migration file text was NOT compared/, mode);
    assert.equal(opted.events.at(-1), "release", mode);
    assert.equal(run([mode], JSON.stringify(rows)).error, null, mode);
  }
});

test("the rollback run takes every listed migration down newest first, then up oldest first, in one transaction", () => {
  const pairs = runner.ROLLBACK_ROUNDTRIP_MIGRATIONS;
  const script = runner.rollbackRoundtripScript(CLUSTER);
  const ran = [...script.matchAll(/^select '(supabase\/\S+)' as running;$/gm)].map((match) => match[1]);
  assert.deepEqual(ran, [...[...pairs].reverse().map((pair) => pair.down), ...pairs.flatMap((pair) => [pair.seed, pair.up, pair.check].filter(Boolean))]);
  assert.equal(ran.length, 2 * pairs.length + 2, "0182 has a seed and a check");
  assert.ok(ran.indexOf("supabase/migrations/down/0181_wine_prices.down.sql") < ran.indexOf("supabase/migrations/down/0180_wine_list_management.down.sql"));
  assert.ok(script.startsWith("BEGIN;\nDO $cluster_guard$"), "the transaction opens before the cluster check and the files");
  assert.deepEqual(sqlStatements(script).filter((statement) => statement.control).map((statement) => statement.keyword), ["begin", "rollback"]);
  // The newest migrations without a gap: a missing one would still stand on what an earlier down file removes.
  const versions = forwardMigrations(join(REPO_ROOT, "supabase/migrations")).map(({ version, name }) => `${version}_${name}`);
  assert.deepEqual(pairs.map((pair) => pair.name), versions.slice(-pairs.length));
});

test("a stopped rollback run names the migration file it reached", () => {
  const stdout = "supabase/migrations/down/0181_wine_prices.down.sql\n";
  assert.throws(() => runner.runRoundtrip({ sql: () => { throw Object.assign(new Error("psql failed: X_REQUIRES_NO_ROWS"), { stdout }); } }, CLUSTER),
    /stopped at supabase\/migrations\/down\/0181_wine_prices\.down\.sql: psql failed: X_REQUIRES_NO_ROWS/);
});

// The suites prove what each guard answers; this proves that the down files still start with those same guards.
const DOWN_GUARDS = {
  "0180_wine_list_management": ["wine_list_management", "public.pilot_list_requests,public.pilot_list_replacements", ["WINE_LIST_DOWN_REQUIRES_DOWN_0181", "WINE_LIST_DOWN_REQUIRES_NO_ROWS"]],
  "0181_wine_prices": ["wine_prices", "public.pilot_list_requests,public.pilot_wine_prices", ["WINE_PRICES_DOWN_REQUIRES_DOWN_0185", "WINE_PRICES_DOWN_REQUIRES_NO_ROWS"]],
  "0185_wine_list_guards": ["wine_list_guards", "public.pilot_list_requests", ["WINE_LIST_GUARDS_DOWN_REQUIRES_NO_ROWS"]],
};
for (const [migration, [name, tables, messages]] of Object.entries(DOWN_GUARDS)) {
  test(`the down guards of ${migration} are the ones its suite proves, and come before anything is dropped`, () => {
    const down = readFileSync(join(REPO_ROOT, `supabase/migrations/down/${migration}.down.sql`), "utf8");
    const tested = [...readFileSync(join(REPO_ROOT, `supabase/tests/${name}.test.sql`), "utf8").matchAll(/\$down\$\n([\s\S]*?)\n\$down\$,'55000','([A-Z0-9_]+)'/g)];
    assert.deepEqual(tested.map((match) => match[2]), messages);
    // The cases of each half run a copy of the row guard of their own: it must be the guard of the down file too.
    const copies = [...readFileSync(join(REPO_ROOT, `supabase/tests/${name}.test.sql`), "utf8").matchAll(/\$guard\$([\s\S]*?)\$guard\$/g)].map((match) => match[1]);
    assert.deepEqual(copies, [tested.at(-1)[1]]);
    const firstDrop = down.search(/^(drop|delete|alter)\b/m);
    for (const [, guard] of tested) {
      const at = down.indexOf(`\n${guard}\n`);
      assert.ok(at > 0 && at < firstDrop, guard);
    }
    // Rows are counted only once no write can be in progress: the grant gate every write holds, then the tables.
    const gate = down.indexOf("\nselect scope_internal.grant_membership_gate(true);\nlock table "), rows = down.indexOf("_DOWN_REQUIRES_NO_ROWS");
    assert.ok(gate > 0 && gate < rows && rows < firstDrop, "the grant gate and the table lock come before the row guard");
    assert.equal(down.slice(gate + 1).split("\n")[1], `lock table ${tables} in access exclusive mode;`);
    assert.doesNotMatch(down.replace(/^--.*$/gm, ""), /cascade/i);
  });
}

const migrationText = (file) => readFileSync(join(REPO_ROOT, "supabase/migrations", file), "utf8");
const functionsIn = (sql) => new Map([...sql.matchAll(/^create (?:or replace )?function ([a-z_.]+)\((?:(?!\ncreate )[\s\S])*?\nend \$\$;$/gm)].map((match) => [match[1], match[0].replace("create or replace", "create")]));

test("0185 takes the grant gate and makes the checks its suite proves before it changes anything", () => {
  const up = migrationText("0185_wine_list_guards.sql").replace(/^--.*\n/gm, "");
  const copies = [...readFileSync(join(REPO_ROOT, "supabase/tests/wine_list_guards.test.sql"), "utf8").matchAll(/\$up\$([\s\S]*?)\$up\$/g)].map((match) => match[1]);
  assert.equal(copies.length, 2);
  assert.ok(up.startsWith(`select scope_internal.grant_membership_gate(true);\n${copies.join("\n")}\ndrop function `));
  assert.match(copies[1], /ONE_PLAN: [^']*Save that price again to start now, which cancels all of them/);
});

test("going back from 0185 gives the functions of 0180 and 0181 again, and still hides removed wines", () => {
  const down = migrationText("down/0185_wine_list_guards.down.sql"), restored = functionsIn(down);
  const earlier = new Map([...functionsIn(migrationText("0180_wine_list_management.sql")), ...functionsIn(migrationText("0181_wine_prices.sql"))]);
  assert.deepEqual([...restored.keys()].sort(), ["list_internal.price_line_valid", "list_internal.venue_instant", "public.pilot_list_replace", "public.pilot_read_wine_prices", "public.pilot_set_wine_prices"]);
  // The prices of removed wines stay hidden: 0181's function, whole, with this one condition of 0185 added.
  const packages = "p.package_id=any(p_package_ids)", listedNow = `
   and exists(select 1 from public.pilot_catalog_approvals x where x.package_id=p.package_id and x.business_id=p_business_id and x.venue_id=p_venue_id
    and x.withdrawn_at is null and x.effective_from<=at_time::date and (x.effective_to is null or x.effective_to>=at_time::date))`;
  const prices = earlier.get("public.pilot_read_wine_prices");
  assert.equal(prices.split(packages).length, 2);
  earlier.set("public.pilot_read_wine_prices", prices.replace(packages, packages + listedNow));
  for (const [name, body] of restored) assert.equal(body, earlier.get(name), name);
  // Who may call them is in the file as well, for each function that anyone may call.
  const callers = down.slice(down.indexOf("\nrevoke all on function "));
  for (const name of ["pilot_set_wine_prices(uuid,uuid,uuid,text,jsonb)", "pilot_read_wine_prices(uuid,uuid,uuid[])", "pilot_list_replace(uuid,uuid,uuid,uuid,jsonb)"]) assert.equal(callers.split(`public.${name}`).length, 3, name);
  assert.match(callers, /^\nrevoke all on function [^;]* from public,anon,authenticated,service_role;\ngrant execute on function [^;]* to authenticated;\n/);
  // The page of the list is not restored: 0185's own, which refuses a place after a removed wine, stays.
  assert.doesNotMatch(down.replace(/^--.*$/gm, ""), /pilot_read_wine_list/);
  assert.match(down, /^-- .*pilot_read_wine_list stays as 0185 left it/m);
  // Whatever 0185 adds goes: each function it creates is dropped or restored.
  for (const [, name] of migrationText("0185_wine_list_guards.sql").matchAll(/^create function ([a-z_.]+)\(/gm)) assert.ok(down.includes(`\ndrop function ${name}(`), name);
});

test("the documented way back runs one transaction that stops at the first error", () => {
  const command = /^psql "\$DATABASE_URL"(?:.*\\\n)*.*$/m.exec(migrationText("down/README.md"))?.[0] ?? "";
  assert.match(command, /--single-transaction/);
  assert.match(command, /-v ON_ERROR_STOP=1/);
  assert.match(command, /-f supabase\/migrations\/down\//);
});
