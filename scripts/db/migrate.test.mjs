// node --test scripts/db/migrate.test.mjs — behavioural checks of db:migrate with an
// injected stack, lock and journal; no Docker, no database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import * as migrateModule from "./migrate.mjs";
import { MAX_PENDING, main, openJournal, parseArgs, readDownFile, revertArgs } from "./migrate.mjs";
import { applyArgs, clientEncodingIn, forwardMigrations, transactionControlIn } from "./migrations.mjs";
import { lexSql } from "./sql-lexer.mjs";
import { topLevelStatementHeads } from "./sql-statements.mjs";
import { CANDIDATE } from "../local/candidate-target.mjs";
import { stackReaders } from "../local/live-stack.mjs";
import { DATA_DIRECTORY, DB_CONTAINER, HISTORY_QUERY, expectedHistory } from "./stack.mjs";

const NAMES = ["alpha", "bravo", "charlie", "delta", "echo"];

/** A temp checkout: five forward migrations, each with a paired down file, and a temp HOME. */
function fixture({ downs = NAMES.map((_, i) => i) } = {}) {
  const root = mkdtempSync(join(tmpdir(), "terroir-migrate-"));
  const directory = join(root, "migrations");
  const home = join(root, "home");
  mkdirSync(join(directory, "down"), { recursive: true });
  mkdirSync(home);
  NAMES.forEach((name, i) => {
    const version = String(i + 1).padStart(4, "0");
    writeFileSync(join(directory, `${version}_${name}.sql`), `create table public.t_${name} (id int);\n`);
    if (downs.includes(i)) writeFileSync(join(directory, "down", `${version}_${name}.down.sql`), `-- reverses ${version}\ndrop table if exists public.t_${name};\n`);
  });
  return { root, directory, home, migrations: forwardMigrations(directory) };
}

/**
 * A stateful fake stack: the history rows HISTORY_QUERY returns, changed only by the
 * writer, which understands an apply (applyArgs input) and a revert (down + delete).
 */
function fakeStack(f, rows) {
  const state = { rows: rows.map((row) => [...row]), writes: [] };
  const stack = {
    systemIdentifier: "7000000000000000001",
    read: (query) => {
      assert.equal(query, HISTORY_QUERY);
      return JSON.stringify(state.rows);
    },
    write: (args, input) => {
      state.writes.push({ args, input });
      const applied = f.migrations.find((migration) => applyArgs(migration).input === input);
      if (applied) {
        state.rows.push(expectedHistory([applied])[0]);
        return "";
      }
      const deleted = /delete from supabase_migrations\.schema_migrations where version = '(\d{4})';/.exec(input);
      if (deleted) {
        state.rows = state.rows.filter((row) => row[0] !== deleted[1]);
        return "";
      }
      throw new Error("fake psql: unexpected input");
    },
  };
  return { state, stack };
}

function deps(f, stack, extra = {}) {
  const log = [];
  const lock = { taken: 0, released: 0 };
  return {
    log,
    lock,
    deps: {
      preflight: () => undefined,
      directory: f.directory,
      lock: () => { lock.taken += 1; return () => { lock.released += 1; }; },
      connect: () => stack,
      openJournal: () => openJournal(f.home),
      now: () => "2026-01-01T00:00:00.000Z",
      log: (line) => log.push(line),
      ...extra,
    },
  };
}

const journalFile = (f) => join(f.home, ".cache/terroir-rebuild/migrate-journal.jsonl");
const journalLines = (f) => (existsSync(journalFile(f)) ? readFileSync(journalFile(f), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
const recorded = (f, count) => expectedHistory(f.migrations.slice(0, count));

function withFixture(body, options) {
  const f = fixture(options);
  try {
    body(f);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

test("a recorded prefix applies only the pending files, in order, one transaction each, and journals each", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 3));
  const run = deps(f, stack);
  main([], run.deps);
  assert.deepEqual(state.writes.map((write) => write.args), [["-1", "-f", "-"], ["-1", "-f", "-"]]);
  assert.deepEqual(state.writes.map((write) => write.input), [applyArgs(f.migrations[3]).input, applyArgs(f.migrations[4]).input]);
  assert.deepEqual(state.rows, recorded(f, 5));
  const lines = journalLines(f);
  assert.deepEqual(lines.map((line) => [line.action, line.version, line.name]), [["apply", "0004", "delta"], ["apply", "0005", "echo"]]);
  assert.equal(lines[0].systemIdentifier, "7000000000000000001");
  assert.match(lines[0].sha256, /^[0-9a-f]{64}$/);
  assert.equal(lines[0].time, "2026-01-01T00:00:00.000Z");
  assert.equal(statSync(journalFile(f)).mode & 0o777, 0o600);
  assert.equal(statSync(join(f.home, ".cache/terroir-rebuild")).mode & 0o777, 0o700);
  assert.deepEqual(run.lock, { taken: 1, released: 1 });
}));

const MISMATCHES = {
  "a different name": (rows) => { rows[1][1] = "other"; },
  "a different version": (rows) => { rows[1][0] = "0009"; },
  "different recorded statements": (rows) => { rows[2][2] = "0".repeat(32); },
  "a recorded row the checkout does not have": (rows) => { rows.push(["0006", "foxtrot", "0".repeat(32), 1]); },
  "a legacy history with no recorded statements": (rows) => { for (const row of rows) { row[2] = null; row[3] = null; } },
  "a history that recorded empty statements": (rows) => { for (const row of rows) { row[2] = null; row[3] = 0; } },
  "a row out of order": (rows) => { [rows[0], rows[1]] = [rows[1], rows[0]]; },
};

for (const [name, mutate] of Object.entries(MISMATCHES)) {
  test(`apply refuses ${name} and writes nothing`, () => withFixture((f) => {
    const rows = recorded(f, 3);
    mutate(rows);
    const { state, stack } = fakeStack(f, rows);
    const run = deps(f, stack);
    assert.throws(() => main([], run.deps), /not an exact prefix/);
    assert.equal(state.writes.length, 0);
    assert.equal(existsSync(journalFile(f)), false);
    assert.deepEqual(run.lock, { taken: 1, released: 1 });
  }));
}

test("apply refuses a history answer that is not a JSON array", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, []);
  const run = deps(f, { ...stack, read: () => "not json" });
  assert.throws(() => main([], run.deps), /not a JSON array/);
  assert.equal(state.writes.length, 0);
}));

test("a pending migration without a paired down file is refused before any write", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 3));
  assert.throws(() => main([], deps(f, stack).deps), /0005_echo has no paired down file/);
  assert.equal(state.writes.length, 0);
  assert.equal(existsSync(journalFile(f)), false);
}, { downs: [0, 1, 2, 3] }));

test("a down file that is a symlink or holds no statement is refused", () => withFixture((f) => {
  const down = join(f.directory, "down", "0005_echo.down.sql");
  writeFileSync(join(f.root, "elsewhere.sql"), "drop table public.t_echo;\n");
  symlinkSync(join(f.root, "elsewhere.sql"), down);
  const first = fakeStack(f, recorded(f, 4));
  assert.throws(() => main([], deps(f, first.stack).deps), /not a regular file/);
  rmSync(down);
  writeFileSync(down, "-- Not reversible: adds an enum value\n");
  const second = fakeStack(f, recorded(f, 4));
  assert.throws(() => main([], deps(f, second.stack).deps), /holds no statement/);
  assert.equal(first.state.writes.length + second.state.writes.length, 0);
}, { downs: [0, 1, 2, 3] }));

test(`more than ${MAX_PENDING} pending migrations are refused (rebuild instead)`, () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 1));
  assert.throws(() => main([], deps(f, stack).deps), /4 migrations are pending.*rebuild instead/);
  assert.equal(state.writes.length, 0);
  assert.equal(existsSync(journalFile(f)), false);
}));

test(`a stack more than ${MAX_PENDING} behind is told to rebuild before any down file is read`, () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 1));
  let message = "";
  assert.throws(() => main([], deps(f, stack).deps), (error) => { message = error.message; return true; });
  assert.match(message, /4 migrations are pending.*rebuild instead/);
  assert.doesNotMatch(message, /down file/);
  assert.equal(state.writes.length, 0);
  assert.equal(existsSync(journalFile(f)), false);
}, { downs: [0, 1, 2, 3] }));

test("nothing pending returns without a write and says so", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 5));
  const run = deps(f, stack);
  main([], run.deps);
  assert.equal(state.writes.length, 0);
  assert.ok(run.log.some((line) => line.includes("nothing to apply")));
  assert.equal(existsSync(journalFile(f)), false);
}));

test("a dry run makes every check and prints the plan but never calls the writer", () => withFixture((f) => {
  const apply = fakeStack(f, recorded(f, 3));
  const applyRun = deps(f, { ...apply.stack, write: () => assert.fail("dry run wrote") });
  main(["--dry-run"], applyRun.deps);
  assert.ok(applyRun.log.some((line) => line.includes("apply 0004_delta")));
  assert.ok(applyRun.log.some((line) => line.includes("nothing written")));
  const revert = fakeStack(f, recorded(f, 5));
  const revertRun = deps(f, { ...revert.stack, write: () => assert.fail("dry run wrote") });
  main(["--revert", "0005", "--dry-run"], revertRun.deps);
  assert.ok(revertRun.log.some((line) => line.includes("where version = '0005'")));
  const refused = fakeStack(f, recorded(f, 1));
  assert.throws(() => main(["--dry-run"], deps(f, { ...refused.stack, write: () => assert.fail("dry run wrote") }).deps), /pending/);
  assert.equal(existsSync(journalFile(f)), false);
}));

test("revert of any version but the newest is refused", () => withFixture((f) => {
  for (const version of ["0004", "0001", "0006"]) {
    const { state, stack } = fakeStack(f, recorded(f, 5));
    assert.throws(() => main(["--revert", version], deps(f, stack).deps), /not the newest recorded migration \(0005\)/);
    assert.equal(state.writes.length, 0);
  }
  assert.equal(existsSync(journalFile(f)), false);
}));

test("revert needs the full history with recorded statements", () => withFixture((f) => {
  const partial = fakeStack(f, recorded(f, 4));
  assert.throws(() => main(["--revert", "0004"], deps(f, partial.stack).deps), /does not match/);
  const legacyRows = recorded(f, 5).map(([version, name]) => [version, name, null, null]);
  const legacy = fakeStack(f, legacyRows);
  assert.throws(() => main(["--revert", "0005"], deps(f, legacy.stack).deps), /recorded no file text/);
  assert.equal(partial.state.writes.length + legacy.state.writes.length, 0);
}));

test("revert runs the down file and the history delete in one psql -1 call, then checks the history", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 5));
  const run = deps(f, stack);
  main(["--revert", "0005"], run.deps);
  assert.equal(state.writes.length, 1);
  const [{ args, input }] = state.writes;
  assert.deepEqual(args, ["-1", "-f", "-"]);
  const down = readFileSync(join(f.directory, "down", "0005_echo.down.sql"), "utf8");
  assert.ok(input.startsWith(down));
  assert.ok(input.indexOf("delete from supabase_migrations.schema_migrations where version = '0005';") > down.length);
  assert.deepEqual(state.rows, recorded(f, 4));
  assert.deepEqual(journalLines(f).map((line) => [line.action, line.version, line.name]), [["revert", "0005", "echo"]]);
  assert.deepEqual(run.lock, { taken: 1, released: 1 });
}));

test("a revert whose history still holds the row afterwards fails", () => withFixture((f) => {
  const { stack } = fakeStack(f, recorded(f, 5));
  const run = deps(f, { ...stack, write: () => "" });
  assert.throws(() => main(["--revert", "0005"], run.deps), /does not equal this checkout's migrations without it/);
}));

test("revertArgs builds the delete from the checkout's version only", () => withFixture((f) => {
  assert.throws(() => revertArgs({ ...f.migrations[4], version: "0005' or '1'='1" }, { sql: "select 1;" }), /invalid migration version/);
}));

test("the lock is released after a thrown error, and a failed file keeps the earlier journal line", () => withFixture((f) => {
  const broken = deps(f, null, { connect: () => { throw new Error("stack check failed"); } });
  assert.throws(() => main([], broken.deps), /stack check failed/);
  assert.deepEqual(broken.lock, { taken: 1, released: 1 });

  const { state, stack } = fakeStack(f, recorded(f, 3));
  const failing = deps(f, { ...stack, write: (args, input) => {
    if (input === applyArgs(f.migrations[4]).input) throw new Error("psql failed (exit 3)");
    return stack.write(args, input);
  } });
  assert.throws(() => main([], failing.deps), /migration 0005_echo failed/);
  assert.deepEqual(failing.lock, { taken: 1, released: 1 });
  assert.deepEqual(journalLines(f).map((line) => line.version), ["0004"]);
  assert.deepEqual(state.rows, recorded(f, 4));
}));

test("only the four forms are accepted; anything else is refused before the lock", () => withFixture((f) => {
  assert.deepEqual(parseArgs([]), { mode: "apply", version: null, dryRun: false });
  assert.deepEqual(parseArgs(["--dry-run"]), { mode: "apply", version: null, dryRun: true });
  assert.deepEqual(parseArgs(["--revert", "0170"]), { mode: "revert", version: "0170", dryRun: false });
  assert.deepEqual(parseArgs(["--revert", "0170", "--dry-run"]), { mode: "revert", version: "0170", dryRun: true });
  for (const argv of [["--force"], ["apply"], ["--revert"], ["--revert", "170"], ["--revert=0170"], ["--revert", "0170", "--revert", "0169"],
    ["--dry-run", "--dry-run"], ["--revert", "--dry-run"], ["--revert", "0170", "extra"]]) {
    const run = deps(f, null, { preflight: () => assert.fail("preflight ran") });
    assert.throws(() => main(argv, run.deps), /REFUSING/, argv.join(" "));
    assert.equal(run.lock.taken, 0);
  }
  const script = fileURLToPath(new URL("./migrate.mjs", import.meta.url));
  const cli = spawnSync(process.execPath, [script, "--unknown"], { encoding: "utf8", env: { PATH: process.env.PATH, HOME: f.home } });
  assert.equal(cli.status, 1);
  assert.match(cli.stderr, /REFUSING: --unknown is not accepted/);
  assert.equal(existsSync(join(f.home, ".cache")), false);
}));

// The transaction-control lexer: what would break the one psql -1 transaction a file
// runs in with its history row.
const REPORTED = {
  "commit after a semicolon on one line": ["select 1; commit;", ["line 1: commit"]],
  "every transaction head, any case and spacing": [
    "BEGIN;\nstart transaction;\n  Commit;\nend;\nrollback;\nabort;\nsavepoint s;\nrelease s;\nprepare transaction 'x';\ncommit prepared 'x';\nrollback prepared 'x';\n",
    ["line 1: begin", "line 2: start", "line 3: commit", "line 4: end", "line 5: rollback", "line 6: abort", "line 7: savepoint", "line 8: release", "line 9: prepare", "line 10: commit", "line 11: rollback"],
  ],
  "a last statement with no semicolon": ["select 1;\ncommit", ["line 2: commit"]],
  "a head after a block comment": ["/* setup */ commit;", ["line 1: commit"]],
  "a head after a CR-ended line comment": ["-- note\rcommit;", ["line 1: commit"]],
  "a head after a dollar-quoted statement": ["do $$ begin end $$; begin;", ["line 1: begin"]],
  "a positional parameter is not a dollar quote": ["select $1; commit;", ["line 1: commit"]],
  "a quit meta-command line": ["select 1;\n\\q\n", ["line 2: psql meta-command \\q"]],
  "an include meta-command line": ["\\i other.sql\nselect 1;", ["line 1: psql meta-command \\i"]],
  "a shell meta-command line after blanks": ["select 1;\n   \\! cmd\n", ["line 2: psql meta-command \\!"]],
  "a meta-command after SQL on the same line": ["select 1 \\g\n", ["line 1: psql meta-command \\g"]],
  "a meta-command after a closed string": ["select 'a'; \\q", ["line 1: psql meta-command \\q"]],
  "BEGIN ATOMIC (fails closed)": ["create function f() returns int language sql begin atomic select 1; end;", ["line 1: end"]],
  // psql counts every byte at or above 0x80 as an identifier character, so x$$ below
  // is one identifier and no dollar quote opens.
  "a commit after a non-ASCII symbol identifier ending in $$": ["select 1 as \u00d7$$;\ncommit;\nselect 1 as \u00d7$$;\n", ["line 2: commit"]],
  "a commit after a decomposed accent identifier ending in $$": ["select 1 as cafe\u0301$$;\ncommit;\nselect 1 as cafe\u0301$$;\n", ["line 2: commit"]],
  "a commit after a no-break space identifier ending in $$": ["select 1 as x\u00a0$$;\ncommit;\nselect 1 as x\u00a0$$;\n", ["line 2: commit"]],
  // Only space, tab, LF, CR, FF and VT are blanks: a no-break space starts an identifier.
  "a commit after a no-break space that starts an identifier ending in $$": ["select 1,\u00a0$$;\ncommit;\nselect 1,\u00a0$$;\n", ["line 2: commit"]],
  // A digit is not an identifier start: 1$$ is a number, then a dollar quote, as in psql.
  "a commit after a number followed by a dollar quote": ["select 1$$ $$;\ncommit;\nselect $$ 1$$, $$ $$;\n", ["line 2: commit"]],
  "a commit after an E string with a doubled quote and an escaped quote": ["select e'a''b\\'c'; commit;", ["line 1: commit"]],
  // A plain string whose end depends on standard_conforming_strings: both readings.
  "a commit after standard_conforming_strings is turned off": [
    "set standard_conforming_strings = off;\nselect '\\'';\ncommit;\n-- '\n",
    ["line 2: a quote after a backslash in a '' string (read differently with standard_conforming_strings off)", "line 3: commit"],
  ],
  "a commit after a string ending in a backslash (setting on)": ["select 'a\\';\ncommit;\n--'\n", ["line 1: a quote after a backslash in a '' string (read differently with standard_conforming_strings off)", "line 2: commit"]],
  "a commit after a leading byte order mark, which psql drops": ["\ufeffcommit;\n", ["line 1: commit"]],
  "a NUL character, after which psql drops the rest of the line": ["select 1; \u0000/*\ncommit;\n*/\n", ["line 1: a NUL character (psql drops the rest of its line)"]],
  "a NUL character in a file that does not scan": ["select '\u0000;\n", ["line 1: a NUL character (psql drops the rest of its line)"]],
  // After a digit, e is number junk (psql 15+), so the string after it is plain.
  "a commit after a number-junk e before a string ending in a backslash": ["select 1e'a\\';\ncommit;\n--'\n", ["line 1: a quote after a backslash in a '' string (read differently with standard_conforming_strings off)", "line 2: commit"]],
  "an N string ending in a backslash": ["select n'a\\';\ncommit;\n--'\n", ["line 1: a quote after a backslash in a '' string (read differently with standard_conforming_strings off)", "line 2: commit"]],
};

for (const [name, [sql, expected]] of Object.entries(REPORTED)) {
  test(`the lexer reports ${name}`, () => {
    assert.deepEqual(transactionControlIn(sql), expected);
  });
}

const ACCEPTED = {
  "plpgsql BEGIN/END/COMMIT inside $$": "create function f() returns void language plpgsql as $$\nbegin\n  commit;\n  rollback;\nend;\n$$;\n",
  "a DO body with a $tag$ quote holding $$": "do $body$\nbegin\n  perform '$$';\n  commit;\nend\n$body$;\n",
  "a backslash inside a plain string": "select 'a\\b'; select 'c\\q';",
  "an E string with an escaped quote": "select e'it\\'s; commit; \\q';",
  "a doubled quote in a string": "select 'it''s; commit;';",
  "a quoted identifier": "select \"a;commit\" from t; create table \"begin\" (id int);",
  "nested block comments": "/* outer /* inner; commit; */ still comment; commit; \\q */ select 1;",
  "a line comment": "-- commit;\n-- \\q\nselect 1; -- begin;",
  "a backslash inside a dollar-quoted body": "do $$ begin raise notice '\\q'; end $$;",
  "keywords that are not statement heads": "create table t (begin_at int, commit_id int);\nselect commit from x;\nalter table t rename column ended to ended_at;",
  "an identifier holding a dollar sign": "select x$tag$ from y;",
  "an even run of backslashes before a closing quote": "select 'c\\\\', n'\\\\'; select 1;",
  "B, X and U& strings, which never take backslash escapes": "select b'1', x'\\', u&'\\'; select 1;",
  "a non-ASCII identifier with a dollar quote after a blank": "do \u00d7 $$ begin commit; end $$;",
};

for (const [name, sql] of Object.entries(ACCEPTED)) {
  test(`the lexer accepts ${name}`, () => {
    assert.deepEqual(transactionControlIn(sql), []);
  });
}

test("the lexer throws on an unterminated span rather than guess", () => {
  for (const sql of ["select 'open;", "select \"open;", "/* open /* nested */ commit;", "do $$ begin; commit;", "select e'\\';"]) {
    assert.throws(() => transactionControlIn(sql), /unterminated/, sql);
  }
});

test("the shared scanner yields typed spans and stops at an unterminated one", () => {
  const sql = "select e'a\\'b', \"q\" -- c\n/* a /* b */ */ $t$ x $t$; \\echo hi\nselect 'open";
  const { spans, unterminated } = lexSql(sql);
  assert.deepEqual(spans.map((span) => [span.kind, sql.slice(span.start, span.end)]), [
    ["word", "select"], ["word", "e"], ["string", "'a\\'b'"], ["identifier", '"q"'], ["line-comment", "-- c"],
    ["block-comment", "/* a /* b */ */"], ["dollar", "$t$ x $t$"], ["meta", "\\echo hi"], ["word", "select"],
  ]);
  assert.equal(spans[2].escapes, true);
  assert.equal(unterminated.message, "unterminated string");
});

// Statement heads read with psql's classes. Where the earlier Unicode-class reading
// (\s blanks, \p{L} names, no dollar quote after a name character) would read a
// different head or span, the heads refuse the shape: psql reads each of these as
// the head scan's spans do, and the refusal keeps every LOCK the earlier reading found.
const HEADS_REFUSED = {
  "a no-break space inside a first word": ["lock\u00a0table t;", /first word/],
  "a line separator before a first word": ["select 1;\u2028lock table t;", /first word/],
  "a symbol inside a first word": ["lock\u00d7 t;", /first word/],
  "a symbol right before $$": ["select x\u00d7$$; lock t; $$;", /right before \$/],
  "a symbol right before E''": ["select x\u00d7e'\\'; lock t; --';", /right before E''/],
  "a symbol in a dollar-quote tag": ["select $\u00d7$; lock t; $\u00d7$;", /dollar-quote tag/],
  "a tag that starts with a non-ASCII digit, closed": ["select $\u0663$; lock t; $\u0663$;", /dollar-quote tag that starts with/],
  "a first word that starts with a non-ASCII digit": ["\u0663abc;", /first word/],
  "a first word that starts with a non-ASCII digit before lock": ["\u0663lock t;", /first word/],
  "a symbol right before a named tag": ["select x\u00d7$a$; lock t; $a$;", /right before \$/],
  "a symbol later in a dollar-quote tag": ["select $a\u00d7$; lock t; $a\u00d7$;", /dollar-quote tag with/],
  "a dollar quote right after a digit": ["select 1$$; lock t; $$;", /right after a digit or a dollar sign/],
  "a dollar quote right after a dollar quote": ["select $$a$$$$; lock t; $$;", /right after a digit or a dollar sign/],
  "an E string right after a dollar sign": ["select $e'\\'; lock t; --';", /E'' string right after a dollar sign/],
};

for (const [name, [sql, pattern]] of Object.entries(HEADS_REFUSED)) {
  test(`the statement heads refuse ${name}`, () => {
    assert.throws(() => topLevelStatementHeads(sql), pattern);
  });
}

// Where psql opens a span the earlier reading did not, and nothing closes it, the heads
// refuse an unterminated span: a tag may start with any non-ASCII character, a dollar quote
// opens after a digit or another dollar quote, and E'' after a lone $ takes escapes.
const HEADS_UNTERMINATED = {
  "a tag that starts with a non-ASCII digit": ["select $\u0663$;", /unterminated dollar quote \$\u0663\$/],
  "a tag that starts with a no-break space": ["select \"q\"$\u00a0$;", /unterminated dollar quote/],
  "a dollar quote right after a digit": ["select 1$$;", /unterminated dollar quote \$\$/],
  "a dollar quote right after a dollar quote": ["select $$a$$$$;", /unterminated dollar quote \$\$/],
  "an E string right after a dollar sign": ["select $e'\\';", /unterminated string/],
};

for (const [name, [sql, pattern]] of Object.entries(HEADS_UNTERMINATED)) {
  test(`the statement heads refuse an unterminated span after ${name}`, () => {
    assert.throws(() => topLevelStatementHeads(sql), pattern);
  });
}

// A symbol before a $ that opens no dollar quote, or before a word that is no E'' prefix,
// reads the same in both readings, so the heads read it as before.
test("the statement heads read a symbol before a $ or a word that opens nothing as before", () => {
  assert.deepEqual(topLevelStatementHeads("select \u00d7$1;"), ["select"]);
  assert.deepEqual(topLevelStatementHeads("select x\u00d7$y;"), ["select"]);
  assert.deepEqual(topLevelStatementHeads("select a\u00d7$, b; lock t;"), ["select", "lock"]);
  assert.deepEqual(topLevelStatementHeads("select x\u00d7a'\\'; lock t; --';"), ["select", "lock"]);
  assert.deepEqual(topLevelStatementHeads("select x\u00d7e, 1; lock t;"), ["select", "lock"]);
});

test("the statement heads read ordinary non-ASCII text and backslashes as before", () => {
  assert.deepEqual(topLevelStatementHeads("select caf\u00e9 from t; -- \u00d7\n(select '\u2014');\ncreate t\u00e9 \u2014 x; \\echo\nlock t;"), ["select", "", "create", ""]);
  assert.deepEqual(topLevelStatementHeads("\ufeffdo $b\u00e9$ begin lock; end $b\u00e9$; e'x'"), ["do", "e"]);
});

test("a migration whose heads would read differently from psql is refused before any write", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-heads-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "select 1$$x$$;\n");
    assert.throws(() => forwardMigrations(dir), /REFUSING: migration 0001_a could not be scanned: line 1: a dollar quote right after a digit/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** One run of main that must refuse with `pattern`, with no write, no journal and (when stated) no lock. */
function assertRefused(f, argv, rows, pattern, { lockTaken } = {}) {
  const { state, stack } = fakeStack(f, rows);
  const run = deps(f, stack);
  assert.throws(() => main(argv, run.deps), pattern);
  assert.equal(state.writes.length, 0);
  assert.equal(existsSync(journalFile(f)), false);
  if (lockTaken !== undefined) assert.equal(run.lock.taken, lockTaken);
  assert.equal(run.lock.taken, run.lock.released);
}

const BAD_DOWNS = {
  "a commit after a semicolon": "drop table if exists public.t_echo; commit;\n",
  "a whole-file BEGIN/COMMIT wrapper": "begin;\ndrop table if exists public.t_echo;\ncommit;\n",
  "a psql include line": "drop table if exists public.t_echo;\n\\i other.sql\n",
  "a psql shell line": "\\! cmd\ndrop table if exists public.t_echo;\n",
  "a commit between non-ASCII identifiers ending in $$": "select 1 as \u00d7$$;\ncommit;\nselect 1 as \u00d7$$;\ndrop table if exists public.t_echo;\n",
  "a commit after a string ending in a backslash": "select 'a\\';\ncommit;\n--'\ndrop table if exists public.t_echo;\n",
  "a commit after a leading byte order mark": "\ufeffcommit;\ndrop table if exists public.t_echo;\n",
  "a NUL character before a comment opener": "drop table if exists public.t_echo; \u0000/*\ncommit;\n*/\n",
};

for (const [name, sql] of Object.entries(BAD_DOWNS)) {
  test(`a pending migration whose down file has ${name} is refused with nothing written`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), sql);
    assertRefused(f, [], recorded(f, 4), /down file of 0005_echo has a top-level transaction statement or psql meta-command/);
    assertRefused(f, ["--dry-run"], recorded(f, 4), /down file of 0005_echo/);
  }));

  test(`a revert whose down file has ${name} is refused with nothing written`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), sql);
    assertRefused(f, ["--revert", "0005"], recorded(f, 5), /down file of 0005_echo has a top-level transaction statement or psql meta-command/);
  }));
}

test("a down file with an unterminated span is refused as unscannable", () => withFixture((f) => {
  writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), "drop table public.t_echo; select $$open;\n");
  assertRefused(f, [], recorded(f, 4), /down file of 0005_echo could not be scanned: unterminated dollar quote/);
}));

const BAD_FORWARDS = {
  "a commit after a semicolon": "create table public.t_foxtrot (id int); commit;\n",
  "a psql quit line": "create table public.t_foxtrot (id int);\n\\q\n",
  "a commit between non-ASCII identifiers ending in $$": "select 1 as \u00d7$$;\ncommit;\nselect 1 as \u00d7$$;\n",
  "a commit between decomposed accent identifiers ending in $$": "select 1 as cafe\u0301$$;\ncommit;\nselect 1 as cafe\u0301$$;\n",
  "a commit between no-break space identifiers ending in $$": "select 1 as x\u00a0$$;\ncommit;\nselect 1 as x\u00a0$$;\n",
  "a commit after standard_conforming_strings is turned off": "set standard_conforming_strings = off;\nselect '\\'';\ncommit;\n-- '\n",
  "a commit after a leading byte order mark": "\ufeffcommit;\ncreate table public.t_foxtrot (id int);\n",
  "a NUL character before a comment opener": "create table public.t_foxtrot (id int); \u0000/*\ncommit;\n*/\n",
};

for (const [name, sql] of Object.entries(BAD_FORWARDS)) {
  test(`a pending forward file with ${name} is refused before the lock with nothing written`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "0006_foxtrot.sql"), sql);
    writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "drop table public.t_foxtrot;\n");
    assertRefused(f, [], recorded(f, 5), /migration 0006_foxtrot\.sql has a top-level transaction statement or psql meta-command/, { lockTaken: 0 });
  }));
}

test("a plpgsql body with BEGIN/END/COMMIT in a pending forward and down file is applied", () => withFixture((f) => {
  const body = "create function public.f_foxtrot() returns void language plpgsql as $$\nbegin\n  commit;\nend;\n$$;\n";
  writeFileSync(join(f.directory, "0006_foxtrot.sql"), body);
  writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "do $$ begin drop function public.f_foxtrot(); end $$;\n");
  const g = { ...f, migrations: forwardMigrations(f.directory) };
  const { state, stack } = fakeStack(g, expectedHistory(g.migrations.slice(0, 5)));
  main([], deps(g, stack).deps);
  assert.deepEqual(state.rows, expectedHistory(g.migrations));
}));

test("a symlinked down directory is refused before the lock, with nothing written", () => withFixture((f) => {
  const real = join(f.root, "real-down");
  renameSync(join(f.directory, "down"), real);
  symlinkSync(real, join(f.directory, "down"));
  assertRefused(f, [], recorded(f, 4), /supabase\/migrations\/down is not a real directory/, { lockTaken: 0 });
  assertRefused(f, ["--revert", "0005", "--dry-run"], recorded(f, 5), /not a real directory/, { lockTaken: 0 });
  assert.throws(() => readDownFile(f.directory, f.migrations[4]), /not a real directory/);
}));

test("a down directory that is a file is refused before the lock", () => withFixture((f) => {
  rmSync(join(f.directory, "down"), { recursive: true });
  writeFileSync(join(f.directory, "down"), "");
  assertRefused(f, [], recorded(f, 4), /not a real directory/, { lockTaken: 0 });
}));

test("a symlinked down file is refused for an apply and a revert, with nothing written", () => withFixture((f) => {
  const down = join(f.directory, "down", "0005_echo.down.sql");
  writeFileSync(join(f.root, "elsewhere.sql"), "drop table public.t_echo;\n");
  rmSync(down);
  symlinkSync(join(f.root, "elsewhere.sql"), down);
  assertRefused(f, [], recorded(f, 4), /down file of 0005_echo is not a regular file/);
  assertRefused(f, ["--revert", "0005"], recorded(f, 5), /down file of 0005_echo is not a regular file/);
}));

test(`exactly ${MAX_PENDING} pending migrations are applied (the limit itself is allowed)`, () => withFixture((f) => {
  assert.equal(MAX_PENDING, 3);
  const { state, stack } = fakeStack(f, recorded(f, 2));
  main([], deps(f, stack).deps);
  assert.equal(state.writes.length, 3);
  assert.deepEqual(state.rows, recorded(f, 5));
  assert.deepEqual(journalLines(f).map((line) => line.version), ["0003", "0004", "0005"]);
}));

test("an apply whose writer returns but records no history row fails the post-apply check", () => withFixture((f) => {
  const { state, stack } = fakeStack(f, recorded(f, 4));
  const run = deps(f, { ...stack, write: (args, input) => { state.writes.push({ args, input }); return ""; } });
  assert.throws(() => main([], run.deps), /schema_migrations does not match the migration files of this checkout/);
  assert.equal(state.writes.length, 1);
  assert.ok(!run.log.some((line) => line.startsWith("db:migrate ok")));
  assert.deepEqual(run.lock, { taken: 1, released: 1 });
}));

test("a down file that is a FIFO is refused at once, not waited on (checked in a child process)", () => withFixture((f) => {
  const down = join(f.directory, "down", "0005_echo.down.sql");
  rmSync(down);
  assert.equal(spawnSync("mkfifo", [down]).status, 0);
  const migrateUrl = new URL("./migrate.mjs", import.meta.url).href;
  const script = `import(${JSON.stringify(migrateUrl)}).then(({ readDownFile }) => {
    try { readDownFile(process.argv[1], { version: "0005", name: "echo" }); console.log("read"); } catch (error) { console.log(error.message); }
  });`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, f.directory], { encoding: "utf8", timeout: 10_000, env: { PATH: process.env.PATH } });
  assert.equal(child.signal, null, "readDownFile blocked on the FIFO");
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /REFUSING: the down file of 0005_echo is not a regular file \(a directory, FIFO or other special file\)/);
}));

test("a down file that cannot be opened is refused with its error code, not called a symlink", { skip: process.getuid?.() === 0 && "root ignores file modes" }, () => withFixture((f) => {
  const down = join(f.directory, "down", "0005_echo.down.sql");
  chmodSync(down, 0o000);
  try {
    assertRefused(f, [], recorded(f, 4), /down file of 0005_echo could not be opened \(EACCES\)/);
  } finally {
    chmodSync(down, 0o600);
  }
}));

// Design round: the lexer is a drift guard for plainly written UTF-8 files. db:migrate
// pins the session's client encoding to UTF8, refuses a file that is not valid UTF-8,
// and refuses a file that names the client encoding outside a comment.
const CONTAINER_ID = "a".repeat(64);

/** A spawnSync stand-in that records each call and answers with `result`. */
function recordingSpawn(result = { status: 0, stdout: "ok\n", stderr: "" }) {
  const calls = [];
  return { calls, spawn: (command, args, options) => { calls.push({ command, args, options }); return result; } };
}

test("db:migrate's writer and reader run psql in the container with PGCLIENTENCODING=UTF8", () => {
  const { calls, spawn } = recordingSpawn();
  const { read, write } = migrateModule.pinnedClients({ containers: { [DB_CONTAINER]: { id: CONTAINER_ID } } }, spawn);
  assert.equal(write(["-1", "-f", "-"], "select 1;\n"), "ok");
  assert.equal(read("select 2"), "ok");
  assert.equal(calls.length, 2);
  for (const { command, args } of calls) {
    assert.equal(command, "docker");
    // docker exec -e sets the variable for psql inside the container, not for the docker CLI.
    assert.deepEqual(args.slice(0, 6), ["exec", "-i", "-e", "PGCLIENTENCODING=UTF8", CONTAINER_ID, "psql"]);
  }
  assert.deepEqual(calls[0].args.slice(-3), ["-1", "-f", "-"]);
  assert.equal(calls[0].options.input, "select 1;\n");
  assert.deepEqual(calls[1].args.slice(-3), ["-At", "-c", "select 2"]);
});

test("the pinned psql refuses an unpinned container id and reports a failure with its exit code", () => {
  assert.throws(() => migrateModule.pinnedClients({ containers: { [DB_CONTAINER]: { id: "short" } } }, recordingSpawn().spawn), /no full container id/);
  const { spawn } = recordingSpawn({ status: 3, stdout: "", stderr: "ERROR: boom\n" });
  const { write } = migrateModule.pinnedClients({ containers: { [DB_CONTAINER]: { id: CONTAINER_ID } } }, spawn);
  assert.throws(() => write(["-1", "-f", "-"], "select 1;\n"), /psql failed \(exit 3\): ERROR: boom/);
});

/**
 * A fake host `psql` first on PATH: it appends its connection settings, its client
 * encoding and its arguments to `record`, one line per run, and prints the cluster id.
 */
function withFakeHostPsql(body) {
  const dir = mkdtempSync(join(tmpdir(), "terroir-migrate-psql-"));
  const record = join(dir, "record.txt");
  writeFileSync(join(dir, "psql"), [
    "#!/bin/sh",
    `printf 'PGCLIENTENCODING=%s PGHOST=%s PGPORT=%s PGUSER=%s PGDATABASE=%s PGCONNECT_TIMEOUT=%s args=%s\\n' "\${PGCLIENTENCODING-<unset>}" "$PGHOST" "$PGPORT" "$PGUSER" "$PGDATABASE" "$PGCONNECT_TIMEOUT" "$*" >> '${record}'`,
    "echo 7000000000000000001",
    "",
  ].join("\n"));
  chmodSync(join(dir, "psql"), 0o755);
  const path = process.env.PATH;
  process.env.PATH = `${dir}:${path}`;
  try {
    body(() => (existsSync(record) ? readFileSync(record, "utf8").trim().split("\n") : []));
  } finally {
    process.env.PATH = path;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("every psql run db:migrate's stack check starts, in the container and on the host, has PGCLIENTENCODING=UTF8", () => withFakeHostPsql((hostRuns) => {
  const owned = { containers: { [DB_CONTAINER]: { id: CONTAINER_ID } } };
  const docker = [];
  // docker runs are recorded and answered here; the host psql run is real, against the fake on PATH.
  const spawn = (command, args, options) => {
    if (command !== "docker") return spawnSync(command, args, options);
    docker.push(args);
    const query = args.at(-1);
    const stdout = query.includes("pg_control_system") ? `7000000000000000001|${DATA_DIRECTORY}\n` : query === "show client_encoding" ? "UTF8\n" : "";
    return { status: 0, stdout, stderr: "" };
  };
  assert.equal(typeof migrateModule.connectPinned, "function", "migrate.mjs exports the stack connection it uses (connectPinned)");
  const log = [];
  const { systemIdentifier } = migrateModule.connectPinned(owned, (line) => log.push(line), spawn);
  assert.equal(systemIdentifier, "7000000000000000001");
  assert.equal(docker.length, 2, "the container cluster read and the client encoding check");
  for (const args of docker) assert.deepEqual(args.slice(0, 6), ["exec", "-i", "-e", "PGCLIENTENCODING=UTF8", CONTAINER_ID, "psql"]);
  const pinned = hostRuns();
  assert.equal(pinned.length, 1, "one identity read over the database URL with the host psql");
  assert.match(pinned[0], /^PGCLIENTENCODING=UTF8 /);
  // The same read as verify:phase's (live-stack.mjs), apart from the pin.
  stackReaders(owned, () => "").url(CANDIDATE.db);
  const runs = hostRuns();
  assert.equal(runs.length, 2);
  assert.equal(runs[1].replace(/^PGCLIENTENCODING=\S+ /, ""), pinned[0].replace(/^PGCLIENTENCODING=UTF8 /, ""));
  assert.match(runs[1], /args=-X -At -c select system_identifier from pg_control_system\(\)$/);
}));

test("the stack check refuses a session whose client encoding is not UTF8", () => {
  const log = [];
  migrateModule.assertClientEncoding((query) => { assert.equal(query, "show client_encoding"); return "UTF8"; }, (line) => log.push(line));
  assert.ok(log.some((line) => line.includes("client encoding UTF8")));
  assert.throws(() => migrateModule.assertClientEncoding(() => "SJIS", () => undefined), /client encoding is SJIS, not UTF8/);
});

// Not valid UTF-8, with the bad byte in a comment so that only the decode can refuse it;
// and the review's probe written in SJIS bytes (0x95 0x5C), which UTF-8 cannot hold.
const NOT_UTF8 = {
  "a Latin-1 byte in a comment": Buffer.concat([Buffer.from("create table public.t_foxtrot (id int); -- caf"), Buffer.from([0xe9]), Buffer.from("\n")]),
  "a lead byte before a backslash (SJIS bytes)": Buffer.concat([Buffer.from("select e'"), Buffer.from([0x95, 0x5c]), Buffer.from("';\ncommit;\n-- '\n")]),
};

for (const [name, bytes] of Object.entries(NOT_UTF8)) {
  test(`a pending forward file with ${name} is refused as not UTF-8 before the lock`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "0006_foxtrot.sql"), bytes);
    writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "drop table public.t_foxtrot;\n");
    assertRefused(f, [], recorded(f, 5), /migration 0006_foxtrot\.sql is not valid UTF-8/, { lockTaken: 0 });
  }));

  test(`a down file with ${name} is refused as not UTF-8 for an apply and a revert`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), Buffer.concat([Buffer.from("drop table if exists public.t_echo;\n"), bytes]));
    assertRefused(f, [], recorded(f, 4), /down file of 0005_echo is not valid UTF-8; nothing was written/);
    assertRefused(f, ["--revert", "0005", "--dry-run"], recorded(f, 5), /down file of 0005_echo is not valid UTF-8/);
    assertRefused(f, ["--revert", "0005"], recorded(f, 5), /down file of 0005_echo is not valid UTF-8/);
  }));
}

test("a forward file keeps its leading byte order mark (the text checked is the text applied)", () => withFixture((f) => {
  writeFileSync(join(f.directory, "0006_foxtrot.sql"), "\ufeffcreate table public.t_foxtrot (id int);\n");
  assert.equal(forwardMigrations(f.directory).at(-1).sql, "\ufeffcreate table public.t_foxtrot (id int);\n");
}));

// The client encoding named outside a comment: in code, a string, a quoted identifier
// or a dollar-quoted body.
const ENCODING_CHANGES = {
  "SET client_encoding": "set client_encoding = 'SJIS';\n",
  "SET NAMES": "SET NAMES 'SJIS';\n",
  "SET LOCAL NAMES split by a comment and a line break": "set /* local */ local\nnames 'SJIS';\n",
  "set_config with the name in a string": "select set_config('client_encoding', 'SJIS', false);\n",
  "a quoted identifier": "set \"CLIENT_ENCODING\" to 'SJIS';\n",
  "a role default": "alter role authenticated set client_encoding to 'SJIS';\n",
  "a dollar-quoted body": "do $$ begin perform set_config('client_encoding', 'SJIS', false); end $$;\n",
  "a mention after a string holding --": "select '--'; set client_encoding = 'SJIS';\n",
  "the review's probe (client_encoding, then a non-ASCII character before a backslash)": "set client_encoding = 'SJIS';\nselect e'\u00d5\\';\ncommit;\n-- '\n",
};

for (const [name, sql] of Object.entries(ENCODING_CHANGES)) {
  test(`a pending forward file with ${name} is refused before the lock with nothing written`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "0006_foxtrot.sql"), `create table public.t_foxtrot (id int);\n${sql}`);
    writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "drop table public.t_foxtrot;\n");
    assertRefused(f, [], recorded(f, 5), /migration 0006_foxtrot\.sql names or relies on the client encoding \(line \d+: /, { lockTaken: 0 });
  }));

  test(`a down file with ${name} is refused for an apply and a revert`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), `drop table if exists public.t_echo;\n${sql}`);
    assertRefused(f, [], recorded(f, 4), /down file of 0005_echo names or relies on the client encoding \(line \d+: /);
    assertRefused(f, ["--revert", "0005"], recorded(f, 5), /down file of 0005_echo names or relies on the client encoding/);
  }));
}

test("a forward and a down file that name the client encoding only in comments are applied", () => withFixture((f) => {
  writeFileSync(join(f.directory, "0006_foxtrot.sql"),
    "-- client_encoding stays UTF8; SET NAMES is not used\n/* set client_encoding = 'SJIS'; /* set names 'SJIS' */ */\ncreate table public.t_foxtrot (id int);\n");
  writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "-- set client_encoding is not used here\ndrop table public.t_foxtrot;\n");
  const g = { ...f, migrations: forwardMigrations(f.directory) };
  const { state, stack } = fakeStack(g, expectedHistory(g.migrations.slice(0, 5)));
  main([], deps(g, stack).deps);
  assert.deepEqual(state.rows, expectedHistory(g.migrations));
}));

// In SJIS, BIG5 or GBK a byte 0x40-0x7E can end a two-byte character, so psql under
// such an encoding would not see a backslash in a string, or one of @ [ ] ^ ` { | } ~
// in code, right after a non-ASCII character. These would hide a commit if the pin
// were undone at run time (a name built from pieces), so they are refused as well.
const ENCODING_REPORTED = {
  "the review's E-string probe without a SET (U+00D5)": ["select e'\u00d5\\';\ncommit;\n-- '\n", ["line 1: a non-ASCII character before a backslash in a string"]],
  "the review's E-string probe without a SET (U+00C1)": ["select e'\u00c1\\';\ncommit;\n-- '\n", ["line 1: a non-ASCII character before a backslash in a string"]],
  "the review's dollar probe without a SET": ["select 1 as \u00d5[$$;\ncommit;\nselect 1 as \u00d5[$$;\n", ["line 1: a non-ASCII character before [ in code"]],
  "a backslash after a non-ASCII character in a plain string": ["select 'a',\n '\u2019\\\\';\n", ["line 2: a non-ASCII character before a backslash in a string"]],
  "each trail-byte punctuation after a non-ASCII character in code": [
    [..."@[]^`{|}~"].map((ch) => `select 1 as \u00d5${ch};`).join("\n"),
    [..."@[]^`{|}~"].map((ch, i) => `line ${i + 1}: a non-ASCII character before ${ch} in code`),
  ],
};

for (const [name, [sql, expected]] of Object.entries(ENCODING_REPORTED)) {
  test(`the encoding check reports ${name}`, () => {
    assert.deepEqual(clientEncodingIn(sql), expected);
  });
}

const ENCODING_ACCEPTED = {
  "punctuation after a non-ASCII character inside a string (as in 0097)": "select '[\u2019]s', e'\u00d5[', '\u00d5@';",
  "both forms in comments (as in down/0138)": "-- \u2026` and \u00d5\\\n/* \u00d5[ \u00d5\\ */ select 1;",
  "both forms in a dollar-quoted body and a quoted identifier": "do $$ begin raise notice '\u00d5\\ \u00d5['; end $$;\nselect 1 as \"\u00d5[\\\";",
  "a blank between the character and the punctuation": "select 1 as \u00d5 ~ 2, \u00d5 [1];",
  "a non-ASCII character before letters, digits, quotes, $ and parentheses": "select \u00d5a1, \u00d5'x', \u00d5$1, (\u00d5), \"\u00d5\";",
};

for (const [name, sql] of Object.entries(ENCODING_ACCEPTED)) {
  test(`the encoding check accepts ${name}`, () => {
    assert.deepEqual(clientEncodingIn(sql), []);
  });
}

for (const name of ["the review's E-string probe without a SET (U+00D5)", "the review's dollar probe without a SET"]) {
  const [sql] = ENCODING_REPORTED[name];
  test(`a pending forward file with ${name} is refused before the lock with nothing written`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "0006_foxtrot.sql"), sql);
    writeFileSync(join(f.directory, "down", "0006_foxtrot.down.sql"), "drop table public.t_foxtrot;\n");
    assertRefused(f, [], recorded(f, 5), /migration 0006_foxtrot\.sql names or relies on the client encoding \(line 1: a non-ASCII character/, { lockTaken: 0 });
  }));

  test(`a down file with ${name} is refused for an apply and a revert`, () => withFixture((f) => {
    writeFileSync(join(f.directory, "down", "0005_echo.down.sql"), `drop table if exists public.t_echo;\n${sql}`);
    assertRefused(f, [], recorded(f, 4), /down file of 0005_echo names or relies on the client encoding \(line 2: a non-ASCII character/);
    assertRefused(f, ["--revert", "0005"], recorded(f, 5), /down file of 0005_echo names or relies on the client encoding/);
  }));
}
