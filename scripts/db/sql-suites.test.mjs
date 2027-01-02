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
  const { ROLLBACK_ROUNDTRIP_MIGRATIONS: pairs, parseArgs, roundtripScript } = runner;
  assert.deepEqual(parseArgs(["rollback", "0182"]), { mode: "rollback", allowLegacy: false, only: "0182" });
  for (const argv of [["rollback", "0001"], ["rollback", "018"], ["rollback", "0179", "0182"], ["forward", "0182"], ["inventory", "0182"]]) {
    assert.throws(() => parseArgs(argv), /usage: /, argv.join(" "));
  }
  const pair = pairs.find(({ name }) => name.startsWith("0182_"));
  const script = roundtripScript(pair, CLUSTER);
  const at = [pair.down, pair.seed, pair.up, pair.check].map((file) => script.indexOf(readFileSync(join(REPO_ROOT, file), "utf8")));
  assert.ok(at[0] > 0 && at.every((place, index) => index === 0 || place > at[index - 1]), at.join(" "));
  const control = sqlStatements(script).filter((statement) => statement.control).map((statement) => statement.keyword);
  assert.deepEqual(control, ["begin", "rollback"], "only the runner's BEGIN and ROLLBACK");
  assert.ok(script.startsWith("\\set AUTOCOMMIT off\nBEGIN;\n") && script.endsWith("\nROLLBACK;"), "after a commit that nobody saw, psql must not commit the rest too");
});

/** Runs main() on a stand-in for the stack that holds `history` (this checkout's, if none is given) and answers every script with `output` (or what it returns), and a down file that must refuse with `refusal` (null: it lets the row go; not given: the error of that down file, which comes after those it unwinds). What it does goes into `events`. `pinned`: psql was the one with the client encoding pinned. */
function runMain(argv, events, history = JSON.stringify(expectedHistory(forwardMigrations(join(REPO_ROOT, "supabase/migrations")))), output = "1..1\nok 1 - x\nROUND_TRIP_COMPLETE", refusal) {
  const printed = [], note = (event) => { events[events.length] = event; };
  let pinned = false;
  const stack = {
    lock: () => { note("lock"); return () => note("release"); },
    status: () => {}, network: () => "net-1", inspect: () => ({}), confirm: () => CLUSTER, query: () => () => history,
    readers: (_owned, exec) => { pinned = typeof exec === "function"; return { sql: (script) => {
      if (!script.includes("DOWN_DID_NOT_REFUSE")) { note("suite"); return typeof output === "function" ? output() : output; }
      note("refusal");
      if (refusal !== null) throw new Error(refusal ?? `psql failed (exit 3): ERROR:  ${[...script.matchAll(/message='(\w+_DOWN_REQUIRES_\w+)'/g)].at(-1)[1]}\nCONTEXT:  x`);
      return "DOWN_DID_NOT_REFUSE";
    } }; },
  };
  const { log } = console;
  // main() refuses what the test runner adds to the environment candidate-env.sh passes.
  const env = process.env;
  process.env = Object.fromEntries(["HOME", "PATH", "PWD", "TMPDIR", "LANG", "CI"].flatMap((key) => (env[key] === undefined ? [] : [[key, env[key]]])));
  console.log = (line) => { printed[printed.length] = String(line); };
  try { runner.main(argv, stack); } catch (error) { return { error: error.message, printed: "", pinned }; } finally { console.log = log; process.env = env; }
  return { error: null, printed: printed.join("\n"), pinned };
}

test("a round trip that meets a busy table is sent again, three times in all, and no other error is", () => {
  const busy = 'psql failed (exit 3): psql:<stdin>:668: ERROR:  could not obtain lock on relation "sample"', ends = "1..1\nok 1 - x\nROUND_TRIP_COMPLETE";
  const run = (...answers) => { const events = [], out = runMain(["rollback", "0182"], events, undefined, () => { const next = answers.shift(); if (next !== ends) throw new Error(next); return next; }); return [out.error, events.filter((event) => event === "suite").length]; };
  assert.deepEqual(run(ends), [null, 1]);
  assert.deepEqual(run(busy, busy, ends), [null, 3]);
  assert.deepEqual(run(busy, busy, busy, ends), [busy, 3]);
  assert.deepEqual(run("psql failed (exit 3): ERROR:  boom", ends), ["psql failed (exit 3): ERROR:  boom", 1]);
});

/** Calls `check` with a pair of small files, one of each kind that a pair may name, where `role` holds `body` instead. */
function withPair(role, body, check) {
  const files = Object.fromEntries(["unwind", "down", "seed", "up", "check"].map((name) => [name, `supabase/${name}.sql`]));
  const texts = Object.entries(files).map(([name, file]) => [file, name === role ? body : `select '${name}';\n`]);
  return withSuites(Object.fromEntries(texts), (root) => check({ ...files, name: "9999_sample", unwind: [files.unwind], clear: "truncate public.sample;" }, root));
}

for (const role of ["unwind", "down", "seed", "up", "check"]) {
  test(`a round trip refuses a file that could end its transaction (${role})`, () => {
    for (const bad of [
      "commit;", "select 1;\n  -- note\n  COMMIT\n;", "/* lead */ End;", "select 1; rollback", "abort;", "begin;", "start transaction;", "savepoint a;", "release a;",
      "prepare transaction 'x';", "commit and chain;", "do $$begin null;end $$;commit;", "\\c postgres", "\\i other.sql", "select 1 \\g", "select 'open;\ncommit;",
      // The data lines of a COPY are not SQL: a quote in them hides what follows, and without the end mark psql reads the ROLLBACK as data.
      "copy public.sample from stdin;\nit's\n\\.\ncommit;\n-- it's\n", "select '--'; COPY public.sample (a) FROM\n STDIN;\n1\n", "copy (select ';') to program 'x';",
      // Read one way by a simple scan and another way by psql.
      "select 1e--\\r \\\\ commit;", "select 1.e'\\' \\r \\\\ commit; --';", "select :e'\\' \\r \\\\ commit; --';", "\ufeff$$ \\r \\\\ commit; --$$", "select 8 :PROMPT3$$ 1 $$;commit;--$$",
      "select E'a'\n'\\'; commit; --';", "-- a\rcommit;", "select 1;\u0000 'a'\ncommit;",
      "set client_encoding='SJIS'; select E'\u3043\\';commit;--';", "set names 'SJIS';", "set standard_conforming_strings=off;", "select dblink_exec('x','commit');",
      Buffer.from([0x2d, 0x2d, 0x20, 0xff, 0x0a]),
    ]) {
      withPair(role, bad, (pair, root) => assert.throws(() => runner.roundtripScript(pair, CLUSTER, root), new RegExp(`REFUSING: supabase/${role}\\.sql `), String(bad)));
    }
    // Said by the rule that is meant, not by another one that happens to catch the same text.
    for (const [bad, why] of [["select 1;\r\n", /carriage return/], ["select 1;\u0001", /control byte/], ["set client_encoding='SJIS';", /a client encoding change/], ["copy t from stdin;", /transaction: copy t/]]) {
      withPair(role, bad, (pair, root) => assert.throws(() => runner.roundtripScript(pair, CLUSTER, root), why));
    }
    const good = "-- commit;\ncreate function f() returns void language plpgsql as $$\nbegin\n  commit;\nend $$;\nselect 'commit;', \"commit\" from t;\n-- copy t from stdin;\nselect 'copy t from stdin;', 'one'\n  'string';\n";
    withPair(role, good, (pair, root) => assert.ok(runner.roundtripScript(pair, CLUSTER, root).includes(good)));
  });
}

test("a round trip fails if its transaction ended on the way, or if its last lines never ran", () => {
  withPair("up", "select 'up';\n", (pair, root) => {
    const script = runner.roundtripScript(pair, CLUSTER, root), marker = /^set local terroir\.roundtrip_runner = '([0-9a-f]{32})';$/m;
    const at = ["\\set AUTOCOMMIT off", "\nBEGIN;", marker.exec(script)[0], pair.clear, "select 'unwind';", "select 'check';", `is distinct from '${marker.exec(script)[1]}' then raise exception 'ROUND_TRIP_LEFT_RUNNER_TRANSACTION'`,
      "select 'ROUND_TRIP_COMPLETE';", "\nROLLBACK;"].map((part) => script.indexOf(part));
    assert.ok(at.every((place, index) => place > (at[index - 1] ?? -1)), String(at));
    assert.notEqual(marker.exec(runner.roundtripScript(pair, CLUSTER, root))[1], marker.exec(script)[1]);
  });
  for (const output of ["a row", "", "ROUND_TRIP_COMPLETE\na row", "a ROUND_TRIP_COMPLETE"]) {
    const events = [], cut = runMain(["rollback", "0202"], events, undefined, output);
    assert.match(cut.error ?? "", /0202_member_follows .*did not run to its end/, output);
    assert.deepEqual(events, ["lock", "suite", "release"]);
  }
  assert.deepEqual(["forward", "rollback"].map((mode) => runMain([mode], []).pinned), [true, true]);
});

test("rollback checks every file of its round trips before it takes the lock or sends anything", () => {
  const { ROLLBACK_ROUNDTRIP_MIGRATIONS: pairs } = runner;
  const count = pairs.length;
  const run = (body, place = count) => withPair("up", body, (pair, root) => {
    const at = (file) => join(root, file), events = [];
    pairs.splice(place, 0, { ...pair, unwind: pair.unwind.map(at), down: at(pair.down), up: at(pair.up), seed: undefined, check: undefined });
    try { return { ...runMain(["rollback"], events), events }; } finally { pairs.splice(place, 1); }
  });
  for (const place of [0, 5, count]) {
    const refused = run("select 1;\ncommit;\n", place);
    assert.match(refused.error ?? "", /REFUSING: .*supabase\/up\.sql .*line 2: commit/, String(place));
    assert.deepEqual(refused.events, [], String(place));
  }
  const sent = run("select 1;\n");
  assert.equal(sent.error, null);
  assert.deepEqual(sent.events.filter((event) => event !== "refusal"), ["lock", ...Array.from({ length: count + 1 }, () => "suite"), "release"]);
});

/**
 * The tables that the guards of a down file look at. It reads one way of writing a guard, the one the member migrations use:
 * `if exists(select 1 from <schema>.<table>[ where ...])[ or exists(...)] then raise ..., message='<NAME>_DOWN_REQUIRES_<WHAT>';end if;`.
 * In place of a `where`, one more table may be joined by one column of each. Then the guard looks at both.
 * A `do` block that raises in any other way is refused, and so is a guard's message outside such a block. LENT is no guard over rows: it
 * asks whether the account has lent itself the role that owns the access checks.
 */
const LENT = " if exists(select 1 from pg_auth_members m where m.roleid='scope_authorizer'::regrole and m.member=current_user::regrole and m.grantor=current_user::regrole) then\n"
  + "  raise exception using errcode='55000',message='SCOPE_CHECK_PLANS_ROLE_ALREADY_BORROWED';end if;\n";
function guardedTables(file) {
  const text = file.replace(LENT, "");
  const blocks = [...text.matchAll(/\bdo\b[^$;]*(\$\w*\$)([\s\S]*?)\1/gi)].map(([, , body]) => body).join("\n");
  const guards = [...blocks.matchAll(/ if ((?:(?! then\b)[\s\S])*) then\s+raise exception using errcode='55000',message='[A-Z]+(?:_[A-Z]+)*_DOWN_REQUIRES_[A-Z_]+';end if;/g)];
  for (const [where, sign] of [[text, /_down_requires_/gi], [blocks, /\braise\s+exception\b/gi]]) assert.equal(guards.length, [...where.matchAll(sign)].length, "a guard that this test can't read");
  return guards.flatMap(([, condition]) => condition.split(" or ").flatMap((part) => {
    const table = /^exists\(select 1 from ([a-z_]+\.[a-z_]+)(?: where (?:(?!\b(?:select|from|table)\b)[^()])*)?\)$/i.exec(part)?.[1];
    const both = /^exists\(select 1 from ([a-z_]+\.[a-z_]+) ([a-z]) join ([a-z_]+\.[a-z_]+) (?!\2)([a-z]) on \4\.[a-z_]+=\2\.[a-z_]+\)$/.exec(part);
    assert.ok(table || both, `a guard that this test can't read: ${part}`);
    return table ? [table] : [both[1], both[3]];
  }));
}

test("a guard that is written another way is refused, not read as none", () => {
  const raise = "raise exception using errcode='55000',message='SAMPLE_DOWN_REQUIRES_NO_ROWS';end if;";
  const guard = (condition, then = raise) => `do $$begin\n if ${condition} then ${then}\nend $$;\n`, one = "exists(select 1 from public.sample)";
  assert.deepEqual(guardedTables("drop table public.sample;\n"), []);
  assert.deepEqual(guardedTables(guard(one)), ["public.sample"]);
  assert.deepEqual(guardedTables(guard("exists(SELECT 1 FROM public.sample WHERE a='x')")), ["public.sample"]);
  assert.deepEqual(guardedTables(guard(`${one} or exists(select 1 from storage.objects where bucket_id='sample')`, `\n  ${raise}`)), ["public.sample", "storage.objects"]);
  assert.deepEqual(guardedTables(`${guard(one)}do $other$ begin\n if a then b; end if;\n if exists(select 1 from public.other) then ${raise}\nend $other$;\n`), ["public.sample", "public.other"]);
  assert.deepEqual(guardedTables(`do $$begin\n${LENT}end $$;\n${guard(one)}`), ["public.sample"]);
  assert.deepEqual(guardedTables(guard("exists(select 1 from public.sample t join public.other r on r.id=t.id)")), ["public.sample", "public.other"]);
  for (const other of [LENT.replace("exists", "not exists"), LENT.replace(" from pg_auth_members m", " from public.sample m"), LENT + LENT]) assert.throws(() => guardedTables(`do $$begin\n${other}end $$;\n`), /can't read/, other);
  for (const other of [
    "exists(select 1\n from public.sample)", "exists(select 1 from public.sample a join public.other b on true)", "exists(select 1 from public.sample,public.other)",
    "exists(select 1 from only public.sample)", 'exists(select 1 from public."sample")', "exists(select 1 from sample)", "exists(table public.sample)", "(select count(*) from public.sample)>0",
    `${one} or n>0`, `${one} OR exists(select 1 from public.other)`, "exists(select 1 from public.sample where id in (select id from public.other))",
    "exists(select 1 from public.sample t join public.other r on r.id=r.id)", "exists(select 1 from public.sample t join public.other r on r.id=t.id where t.a='x')", "exists(select 1 from public.sample t left join public.other r on r.id=t.id)",
    "exists(select 1 from public.sample t join public.other r on r.id=t.id join public.third s on s.id=t.id)", "exists(select 1 from public.sample t join public.other r on r.id=t.id and false)", "exists(select 1 from public.sample t join public.other t on t.id=t.id)",
    "exists(select 1 from public.sample where a='x' union select 1 from public.other where a='y')", "exists(select 1 from public.sample where a='x' union TABLE public.other)",
  ]) assert.throws(() => guardedTables(guard(other)), /can't read/, other);
  assert.throws(() => guardedTables(guard(one, "raise exception 'SAMPLE_DOWN_REQUIRES_NO_ROWS';end if;")), /can't read/);
  for (const other of ["raise exception 'OTHER_DOWN_REQUIRES_NO_ROWS';end if;", "raise exception using errcode='55000',message='other_down_requires_no_rows';end if;", "raise exception 'rows';end if;", "RAISE\n EXCEPTION 'rows';end if;"]) {
    assert.throws(() => guardedTables(guard(one) + guard(one, other)), /can't read/, other);
    assert.throws(() => guardedTables(guard(one, other).replace("do $$", "do language plpgsql $a$").replace("end $$", "end $a$")), /can't read/, other);
  }
});

test("a round trip of a member migration first empties each table that a down file refuses over, and no other round trip does", () => {
  const { ROLLBACK_ROUNDTRIP_MIGRATIONS: pairs, roundtripScript } = runner;
  const text = (file) => readFileSync(join(REPO_ROOT, file), "utf8");
  for (const pair of pairs) {
    // 0221 belongs to the restaurant side, whose round trips clear nothing.
    if (pair.name < "0198" || pair.name === "0221_cellar_import") { assert.equal(pair.clear, undefined, pair.name); continue; }
    const guarded = [pair.down, ...(pair.unwind ?? [])].flatMap((file) => guardedTables(text(file)));
    assert.deepEqual(guarded.filter((table) => !new RegExp(`[ ,]${table}[ ,]`).test(pair.clear)), [], pair.name);
    const script = roundtripScript(pair, CLUSTER), at = script.indexOf(pair.clear);
    assert.ok(at > 0 && at < script.indexOf(text(pair.unwind?.[0] ?? pair.down)), pair.name);
  }
});

for (const pair of runner.ROLLBACK_ROUNDTRIP_MIGRATIONS.filter(({ refuses }) => refuses)) test(`the down file of ${pair.name} itself is sent over each row that it must refuse, and only its own error will do`, () => {
  const rows = Object.entries(pair.refuses.rows), { error } = pair.refuses;
  const down = readFileSync(join(REPO_ROOT, pair.down), "utf8");
  assert.ok(down.includes(`message='${error}'`));
  for (const [what, row] of rows) {
    const script = runner.refusalScript(pair, row, CLUSTER), at = [pair.clear, row, down, "select 'DOWN_DID_NOT_REFUSE';", "\nROLLBACK;"].map((part) => script.indexOf(part));
    assert.ok(at.every((place, index) => place > (at[index - 1] ?? 0)), `${what}: ${at}`);
    assert.deepEqual(sqlStatements(script).filter(({ control }) => control).map(({ keyword }) => keyword), ["begin", "rollback"], what);
  }
  // Every table that the guard looks at has a row here.
  assert.deepEqual(guardedTables(down).filter((table) => !rows.some(([, row]) => row.split(";").some((part) => part.startsWith(`insert into ${table}(`)))), []);
  const run = (refusal) => { const events = []; return { ...runMain(["rollback", pair.name.slice(0, 4)], events, undefined, undefined, refusal), events }; };
  const good = run(`psql failed (exit 3): ERROR:  ${error}\nCONTEXT:  x`);
  assert.equal(good.error, null);
  assert.deepEqual(good.events, ["lock", ...rows.map(() => "refusal"), "suite", "release"]);
  for (const other of [null, "psql failed (exit 3): ERROR:  could not obtain lock", `psql failed (exit 3): ERROR:  OTHER_${error}`]) {
    const bad = run(other);
    assert.ok((bad.error ?? "").includes(`${pair.name} did not refuse ${rows[0][0]} with ${error}`), `${other}: ${bad.error}`);
    assert.deepEqual(bad.events, ["lock", "refusal", "release"], String(other));
  }
});

test("forward and rollback refuse a history without file text before any suite, and take it only with the flag", () => {
  const rows = expectedHistory(forwardMigrations(join(REPO_ROOT, "supabase/migrations")));
  const legacy = JSON.stringify(rows.map(([version, name]) => [version, name, null, null]));
  const run = (argv, history) => { const events = []; return { ...runMain(argv, events, history), events }; };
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
