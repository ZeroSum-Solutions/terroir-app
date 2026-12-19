// node --test scripts/db/migrate.test.mjs — behavioural checks of db:migrate with an
// injected stack, lock and journal; no Docker, no database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { MAX_PENDING, main, openJournal, parseArgs, revertArgs } from "./migrate.mjs";
import { applyArgs, forwardMigrations } from "./migrations.mjs";
import { HISTORY_QUERY, expectedHistory } from "./stack.mjs";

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
  "a legacy history with no recorded statements": (rows) => { for (const row of rows) { row[2] = null; row[3] = 0; } },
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
  const legacyRows = recorded(f, 5).map(([version, name]) => [version, name, null, 0]);
  const legacy = fakeStack(f, legacyRows);
  assert.throws(() => main(["--revert", "0005"], deps(f, legacy.stack).deps), /does not match this checkout's migrations in full/);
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
