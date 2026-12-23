// node --test scripts/db/db.test.mjs — pure checks; no Docker, no database.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { acquireStackLock, lockDirFor } from "./lock.mjs";
import { applyAll, applyArgs, forwardMigrations, historyInsert } from "./migrations.mjs";
import { checkBuiltHistory, parseArgs, preState } from "./bootstrap.mjs";
import { DATA_DIRECTORY, HISTORY_QUERY, NETWORK, OWNED_ENDPOINTS, assertHistoryMatches, assertOwnedStack, compareHistory, expectedHistory, isEmptyState, isMissingObject, materializeWorkdir, parseState, pinnedQuery, redact } from "./stack.mjs";
import { auditSqlSuiteInventory, parseArgs as parseSuiteArgs } from "./sql-suites.mjs";
import { generatorArgs, parseArgs as parseTypesArgs, writeAtomically, finishTypes, PGMETA_IMAGE_ID } from "./types.mjs";

function tempHome() {
  return mkdtempSync(join(tmpdir(), "terroir-lock-"));
}

test("the lock is host-wide under HOME and refuses a relative HOME", () => {
  assert.equal(lockDirFor("/Users/x"), "/Users/x/.cache/terroir-rebuild/db.lock");
  assert.throws(() => lockDirFor("relative"), /absolute/);
  assert.throws(() => lockDirFor(""), /absolute/);
});

test("the staged workdir holds every email template its config names", () => {
  const home = tempHome();
  try {
    const workdir = materializeWorkdir(home);
    const named = [...readFileSync(join(workdir, "supabase/config.toml"), "utf8").matchAll(/^content_path = "(.+)"$/gm)].map((match) => match[1]);
    assert.deepEqual(named, ["./supabase/templates/recovery.html"]);
    for (const path of named) assert.equal(existsSync(join(workdir, path)), true, path);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a second holder is refused while the first pid is alive", () => {
  const home = tempHome();
  try {
    const release = acquireStackLock({ home, command: "a", worktree: "/w1", pid: 111, alive: () => true });
    assert.throws(() => acquireStackLock({ home, command: "b", worktree: "/w2", pid: 222, alive: () => true }),
      /locked by pid 111 \(a\) from \/w1/);
    release();
    assert.equal(existsSync(lockDirFor(home)), false);
    const again = acquireStackLock({ home, command: "b", worktree: "/w2", pid: 222, alive: () => true });
    again();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a held lock is never reclaimed, even when its pid looks dead; the refusal names the manual command", () => {
  const home = tempHome();
  try {
    acquireStackLock({ home, command: "a", worktree: "/w1", pid: 111, alive: () => true, signals: false });
    assert.throws(() => acquireStackLock({ home, command: "b", worktree: "/w2", pid: 222, alive: () => false, signals: false }),
      (error) => /that pid is not running/.test(error.message) && error.message.includes(`rm -rf '${lockDirFor(home)}'`));
    assert.equal(existsSync(lockDirFor(home)), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a lock with no owner file, bad JSON or no integer pid fails closed", () => {
  const home = tempHome();
  try {
    mkdirSync(lockDirFor(home), { recursive: true });
    const attempt = () => acquireStackLock({ home, command: "c", worktree: "/w3", pid: 333, signals: false });
    assert.throws(attempt, /no readable owner record/);
    writeFileSync(join(lockDirFor(home), "owner.json"), "{not json");
    assert.throws(attempt, /no readable owner record/);
    writeFileSync(join(lockDirFor(home), "owner.json"), JSON.stringify({ pid: "12", command: "x" }));
    assert.throws(attempt, /no readable owner record/);
    assert.equal(existsSync(lockDirFor(home)), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the owner record is published whole (no temp file left behind)", () => {
  const home = tempHome();
  try {
    const release = acquireStackLock({ home, command: "a", worktree: "/w1", pid: 111, signals: false });
    assert.deepEqual(readdirSync(lockDirFor(home)), ["owner.json"]);
    assert.equal(JSON.parse(readFileSync(join(lockDirFor(home), "owner.json"), "utf8")).pid, 111);
    release();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("a kept lock stays, in the name of the process that may still use the stack", () => {
  const home = tempHome();
  try {
    const release = acquireStackLock({ home, command: "a", worktree: "/w1", pid: 111, signals: false });
    assert.equal(release.keep(4242, "check the port"), `rm -rf '${lockDirFor(home)}'`);
    release();
    assert.throws(() => acquireStackLock({ home, command: "b", worktree: "/w2", pid: 222, alive: (pid) => pid === 4242, signals: false }),
      /locked by pid 4242 \(a; check the port\) from \/w1 .*that pid is running/);
    assert.deepEqual(readdirSync(lockDirFor(home)), ["owner.json"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("release never removes a lock another pid holds", () => {
  const home = tempHome();
  try {
    const release = acquireStackLock({ home, command: "a", worktree: "/w1", pid: 111, signals: false });
    // The operator cleared the lock by hand and a later run took it.
    rmSync(lockDirFor(home), { recursive: true });
    acquireStackLock({ home, command: "b", worktree: "/w2", pid: 222, signals: false });
    release();
    assert.equal(existsSync(lockDirFor(home)), true);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("SIGTERM and SIGINT release the lock", async () => {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    const home = tempHome();
    try {
      const script = `import { acquireStackLock } from ${JSON.stringify(new URL("./lock.mjs", import.meta.url).href)};
        acquireStackLock({ home: ${JSON.stringify(home)}, command: "child", worktree: "/w" });
        console.log("held"); setInterval(() => {}, 1000);`;
      const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
      await new Promise((resolve) => child.stdout.once("data", resolve));
      assert.equal(existsSync(lockDirFor(home)), true);
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill(signal);
      await exited;
      assert.equal(existsSync(lockDirFor(home)), false, `${signal} must remove the lock`);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }
});

test("migrations are ordered, named strictly and unique", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-migrations-"));
  try {
    mkdirSync(join(dir, "down"));
    for (const name of ["0002_b.sql", "0001_a.sql"]) writeFileSync(join(dir, name), "select 1;");
    assert.deepEqual(forwardMigrations(dir).map((m) => `${m.version}:${m.name}`), ["0001:a", "0002:b"]);
    writeFileSync(join(dir, "0003_x'; drop table t; --.sql"), "");
    assert.throws(() => forwardMigrations(dir), /unexpected migration file name/);
    rmSync(join(dir, "0003_x'; drop table t; --.sql"));
    writeFileSync(join(dir, "0002_c.sql"), "");
    assert.throws(() => forwardMigrations(dir), /duplicate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("migration validation rejects symlinks, top-level transaction statements and top-level locks before any teardown", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-migrations-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "create table t(id int);\n");
    assert.equal(forwardMigrations(dir)[0].sql, "create table t(id int);\n");
    writeFileSync(join(dir, "0002_b.sql"), "create function f() returns int language plpgsql as $$ begin return 1; end; $$;\n");
    assert.equal(forwardMigrations(dir).length, 2, "plpgsql begin/end inside a body is not transaction control");
    for (const bad of ["commit;", "select 1;\nROLLBACK;", "begin;\nselect 1;", "start transaction;", "abort;"]) {
      writeFileSync(join(dir, "0002_b.sql"), bad);
      assert.throws(() => forwardMigrations(dir), /top-level transaction statement/, bad);
    }
    writeFileSync(join(dir, "0002_b.sql"), "do $$begin\n lock table t in access exclusive mode nowait;\nend $$;\n");
    assert.equal(forwardMigrations(dir).length, 2, "a lock inside a DO block is accepted");
    for (const bad of [
      "lock table t in access exclusive mode nowait;", "select 1;\n  LOCK t;", "do $tag$ begin end $tag$;\nlock table t;",
      "select 1; lock table t;", "select '$$';\nlock t;\nselect '$$';", "select '/*';\nlock t;\nselect '*/';",
      "-- /*\nlock t;\n-- */", "do $$ begin perform '--'; end $$;\nlock t;\ndo $$ begin end $$;",
    ]) {
      writeFileSync(join(dir, "0002_b.sql"), bad);
      assert.throws(() => forwardMigrations(dir), /top-level LOCK statement/, bad);
    }
    for (const good of [
      "/* a /* b */\nlock t;\n*/ select 1;", "do 'begin\nlock t;\nend';", "select 'first\nlock t;\nlast';",
      "create table demo (\n lock boolean\n);", "do $café$ begin\nlock t;\nend $café$;", "select x$tag$ from y;\n",
      "select e'it\\'s; lock t';", "select \"lock\" from t;",
    ]) {
      writeFileSync(join(dir, "0002_b.sql"), good);
      assert.equal(forwardMigrations(dir).length, 2, good);
    }
    writeFileSync(join(dir, "0002_b.sql"), "-- pg-delta: transaction=false\nselect 1;");
    assert.throws(() => forwardMigrations(dir), /opts out of one transaction per file/);
    writeFileSync(join(dir, "0002_b.sql"), "select $$unterminated;");
    assert.throws(() => forwardMigrations(dir), /could not be scanned/);
    rmSync(join(dir, "0002_b.sql"));
    symlinkSync(join(dir, "0001_a.sql"), join(dir, "0003_link.sql"));
    assert.throws(() => forwardMigrations(dir), /not a regular file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the real migration folder passes validation", () => {
  const migrations = forwardMigrations(fileURLToPath(new URL("../../supabase/migrations", import.meta.url)));
  assert.ok(migrations.length > 100 && migrations[0].version === "0001");
});

test("each file and its history row share one psql -1 transaction", () => {
  const sql = "create function f() returns int language sql as $$ select 1 $$; -- trailing comment";
  const { args, input } = applyArgs({ version: "0166", name: "pos_effective_mappings", sql });
  assert.deepEqual(args, ["-1", "-f", "-"]);
  assert.ok(input.startsWith(`${sql}\n;\n`), "the file comes first and a trailing comment cannot swallow the row");
  assert.match(input, /values \('0166', 'pos_effective_mappings', array\[\$terroir_migration_0166\$/);
  assert.ok(input.includes(`$terroir_migration_0166$${sql}$terroir_migration_0166$]);`), "statements hold the exact file text");
});

test("a file that contains its own history quote tag is refused", () => {
  assert.throws(() => historyInsert({ version: "0170", name: "x", sql: "select '$terroir_migration_0170$';" }), /history quote tag/);
});

test("a file ending in a partial history tag is refused", () => {
  assert.throws(() => historyInsert({ version: "0170", name: "x", sql: "select 1; -- $terroir_migration_0170" }), /history quote tag/);
});

test("a history tag collision is refused while loading, before any lock or teardown", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-migrations-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "select 1;\n");
    writeFileSync(join(dir, "0002_b.sql"), "select '$terroir_migration_0002$';\n");
    assert.throws(() => forwardMigrations(dir), /history quote tag/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a migration that copies from stdin is refused while loading", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-copy-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "create table t (v text);\nCOPY t (v) FROM stdin;\n");
    assert.throws(() => forwardMigrations(dir), /FROM STDIN/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("comments neither hide COPY FROM STDIN nor trip the check", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-copy-"));
  try {
    writeFileSync(join(dir, "0001_a.sql"), "create table t (v text);\nCOPY t FROM /* input */ STDIN;\n");
    assert.throws(() => forwardMigrations(dir), /FROM STDIN/);
    writeFileSync(join(dir, "0001_a.sql"), "-- COPY t FROM STDIN;\n/* copy t from stdin */\ncreate table t (v text);\n");
    assert.equal(forwardMigrations(dir).length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the expected history pairs each version and name with the md5 of its text", () => {
  // Literal UTF-8 md5 of "é" (c3 a9), so an encoding slip cannot hide behind the same helper.
  assert.deepEqual(expectedHistory([{ version: "0001", name: "a", sql: "" }, { version: "0002", name: "b", sql: "é" }]),
    [["0001", "a", "d41d8cd98f00b204e9800998ecf8427e", 1], ["0002", "b", "66ddcd97cfdeabb2f6fb8a999b4bc76f", 1]]);
});

test("history comparison is row by row and names legacy rows without statements", () => {
  const files = [{ version: "0001", name: "a", sql: "" }, { version: "0002", name: "b", sql: "x" }];
  const rows = JSON.stringify(expectedHistory(files));
  assert.equal(compareHistory(rows, files), "match");
  assert.equal(compareHistory(JSON.stringify([["0001", "a", null, null], ["0002", "b", null, null]]), files), "legacy");
  assert.equal(compareHistory(JSON.stringify([["0001", "a", null, null]]), files), "mismatch");
  // An empty array is not a row without text, alone or among such rows.
  assert.equal(compareHistory(JSON.stringify([["0001", "a", null, 0], ["0002", "b", null, 0]]), files), "mismatch");
  assert.equal(compareHistory(JSON.stringify([["0001", "a", null, null], ["0002", "b", null, 0]]), files), "mismatch");
  // Text recorded for some rows only.
  assert.equal(compareHistory(JSON.stringify([expectedHistory(files)[0], ["0002", "b", null, null]]), files), "mismatch");
  // A name holding a separator cannot stand in for two rows.
  assert.equal(compareHistory(JSON.stringify([["0001", "a:x:1,0002:b", "d41d8cd98f00b204e9800998ecf8427e", 1]]), files), "mismatch");
  assert.equal(compareHistory("not json", files), "mismatch");
  assert.equal(compareHistory(JSON.stringify([["0001", "a", null, null], ["0002", "b", "abc", 1]]), files), "mismatch");
});

test("a history without file text is refused unless the caller says so; an empty array is refused both ways", () => {
  const files = [{ version: "0001", name: "a", sql: "" }, { version: "0002", name: "b", sql: "x" }];
  const [first, second] = expectedHistory(files);
  const check = (rows, options) => {
    const lines = [];
    const result = assertHistoryMatches(files, () => JSON.stringify(rows), (line) => lines.push(line), options);
    return { result, lines };
  };
  const legacy = [["0001", "a", null, null], ["0002", "b", null, null]];
  assert.deepEqual(check([first, second]), { result: "match", lines: [] });
  assert.deepEqual(check([first, second], { allowLegacy: true }), { result: "match", lines: [] });
  for (const options of [undefined, {}, { allowLegacy: false }, { allowLegacy: "yes" }]) {
    assert.throws(() => check(legacy, options), /REFUSING: .*recorded no file text.*--allow-legacy-history.*--recreate/s, JSON.stringify(options));
  }
  const allowed = check(legacy, { allowLegacy: true });
  assert.equal(allowed.result, "legacy");
  assert.equal(allowed.lines.length, 1);
  assert.match(allowed.lines[0], /^WARNING: migration file text was NOT compared/);
  const refused = {
    "empty arrays": [["0001", "a", null, 0], ["0002", "b", null, 0]],
    "one empty array": [["0001", "a", null, null], ["0002", "b", null, 0]],
    "text for one row only": [first, ["0002", "b", null, null]],
    "no text for the first row only": [["0001", "a", null, null], second],
    "another name without text": [["0001", "a", null, null], ["0002", "c", null, null]],
  };
  for (const [name, rows] of Object.entries(refused)) {
    for (const allowLegacy of [false, true]) {
      assert.throws(() => check(rows, { allowLegacy }), /REFUSING: schema_migrations does not match/, `${name}, allowLegacy ${allowLegacy}`);
    }
  }
  // The query keeps NULL and an empty array apart: array_length answers NULL for both.
  assert.match(HISTORY_QUERY, /cardinality\(statements\)\)/);
  assert.doesNotMatch(HISTORY_QUERY, /array_length|coalesce\((?!json_agg)/);
});

test("the bootstrap's own history check refuses a legacy history and offers no option", () => {
  const files = [{ version: "0001", name: "a", sql: "" }];
  checkBuiltHistory(files, () => JSON.stringify(expectedHistory(files)), () => {});
  const legacy = () => JSON.stringify([["0001", "a", null, null]]);
  assert.throws(() => checkBuiltHistory(files, legacy, () => {}), /REFUSING: .*recorded no file text/);
  assert.throws(() => checkBuiltHistory(files, legacy, () => {}, { allowLegacy: true }), /REFUSING: .*recorded no file text/);
  const source = readFileSync(new URL("./bootstrap.mjs", import.meta.url), "utf8");
  assert.equal(source.match(/assertHistoryMatches\(/g).length, 1);
  assert.match(source, /checkBuiltHistory\(migrations, pinnedQuery\(\{ containers \}\)\);/);
  assert.doesNotMatch(source, /allowLegacy|allow-legacy/);
});

test("the apply loop stops at the first failing file and names it", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-apply-"));
  try {
    for (const name of ["0001_a.sql", "0002_b.sql", "0003_c.sql"]) writeFileSync(join(dir, name), name);
    const seen = [];
    const psql = (args, input) => {
      const file = input.split("\n")[0];
      seen.push(file);
      if (file === "0002_b.sql") throw new Error("boom");
      return "";
    };
    assert.throws(() => applyAll(forwardMigrations(dir), psql, () => {}), /0002_b failed \(rolled back.*: boom/);
    assert.deepEqual(seen, ["0001_a.sql", "0002_b.sql"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("bootstrap accepts only --recreate", () => {
  assert.deepEqual(parseArgs([]), { recreate: false });
  assert.deepEqual(parseArgs(["--recreate"]), { recreate: true });
  assert.throws(() => parseArgs(["--db-url=postgres://elsewhere"]), /unknown/);
});

test("types run the pinned generator by image id with no pull", () => {
  const args = generatorArgs();
  assert.equal(args[args.indexOf("--pull") + 1], "never");
  assert.ok(args.includes(PGMETA_IMAGE_ID));
  assert.equal(args[args.indexOf("--network") + 1], "terroir-rebuild-local-loopback");
});

test("db:types accepts only --check", () => {
  assert.deepEqual(parseTypesArgs([]), { check: false });
  assert.deepEqual(parseTypesArgs(["--check"]), { check: true });
  assert.throws(() => parseTypesArgs(["--chek"]), /unknown db:types argument/);
  assert.throws(() => parseTypesArgs(["--out=/tmp/x"]), /unknown/);
});

test("types are written atomically: the old file survives a failed write", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-types-"));
  try {
    const file = join(dir, "database.ts");
    writeFileSync(file, "old");
    writeAtomically(file, "new");
    assert.equal(readFileSync(file, "utf8"), "new");
    assert.deepEqual(readdirSync(dir), ["database.ts"]);
    assert.throws(() => writeAtomically(join(dir, "missing", "database.ts"), "x"));
    assert.equal(readFileSync(file, "utf8"), "new");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("database state parses strictly and 'empty' covers history, public, auth and storage", () => {
  assert.equal(isEmptyState(parseState("false|0|0|0|0", 0)), true);
  for (const dirty of ["true|0|0|0|0", "false|1|0|0|0", "false|0|1|0|0", "false|0|0|1|0", "false|0|0|0|1"]) {
    assert.equal(isEmptyState(parseState(dirty, 0)), false, dirty);
  }
  for (const bad of ["", " ", "false|0|0|0", "false|0|0|0|x", "0|0|0|0|0", "false|0|0|0|0|0", "false|-1|0|0|0"]) {
    assert.throws(() => parseState(bad, 0), /not the expected shape/, JSON.stringify(bad));
  }
});

test("redact removes keys and connection strings from text that may be printed", () => {
  const clean = redact("key eyJhbGciOi.eyJpc3MiOi.c2ln sb_secret_abc123 postgresql://postgres:pw@127.0.0.1:58322/postgres done");
  assert.ok(!/eyJ|sb_secret|postgresql:|pw@/.test(clean), clean);
});

// --- bootstrap pre-state decision table (no Docker: every call is injected) ---

const EMPTY = { historyTable: false, historyRows: 0, publicRelations: 0, publicFunctions: 0, authUsers: 0, storageObjects: 0 };
const FULL = { ...EMPTY, historyTable: true, historyRows: 141, publicRelations: 508 };
const OURS = { Config: { Labels: { "com.supabase.cli.project": "terroir-rebuild-local" } }, State: { Running: true } };

/** Fake docker layer; `calls` records the order of everything that ran. */
function fakes({ container = null, volumes = [], state, note, afterStop = {} }) {
  const calls = [];
  let stopped = false;
  return {
    calls,
    deps: {
      inspectContainer: () => { calls.push("inspect"); return stopped ? (afterStop.container ?? null) : container; },
      projectVolumes: () => { calls.push("volumes"); return stopped ? (afterStop.volumes ?? []) : volumes; },
      readOwnedState: () => { calls.push("read-state"); return { state, note }; },
      stop: () => { calls.push("stop"); stopped = true; },
      log: () => {},
    },
  };
}

test("--recreate stops and removes the stack even when the database looks empty", () => {
  const empty = fakes({ container: OURS, state: EMPTY });
  preState(true, "/w", empty.deps);
  assert.ok(empty.calls.includes("stop"), "an empty-looking database must still be recreated");
  const none = fakes({ container: null, volumes: [] });
  preState(true, "/w", none.deps);
  assert.ok(none.calls.includes("stop"), "no container must still stop and clear orphan volumes");
  const orphans = fakes({ container: null, volumes: ["v1"] });
  preState(true, "/w", orphans.deps);
  assert.ok(orphans.calls.includes("stop"));
});

test("--recreate fails if a container or volume survives the stop", () => {
  assert.throws(() => preState(true, "/w", fakes({ container: OURS, state: FULL, afterStop: { container: OURS } }).deps), /survived supabase stop/);
  assert.throws(() => preState(true, "/w", fakes({ container: OURS, state: FULL, afterStop: { volumes: ["v1"] } }).deps), /survived supabase stop/);
});

test("a plain run proceeds only on no stack or an owned, empty database", () => {
  preState(false, "/w", fakes({ container: null }).deps);
  const ok = fakes({ container: OURS, state: EMPTY });
  preState(false, "/w", ok.deps);
  assert.ok(!ok.calls.includes("stop"));
  for (const refused of [
    fakes({ container: OURS, state: FULL }),
    fakes({ container: OURS, state: { ...EMPTY, authUsers: 1 } }),
    fakes({ container: OURS, state: { ...EMPTY, storageObjects: 1 } }),
    fakes({ container: OURS, state: undefined, note: "its database container is not running" }),
    fakes({ container: null, volumes: ["v1"] }),
  ]) {
    assert.throws(() => preState(false, "/w", refused.deps), /not empty|REFUSING/);
    assert.ok(!refused.calls.includes("stop"), "a plain run never tears anything down");
  }
});

test("a container that is not labelled for this project is refused before any state is read", () => {
  const foreign = fakes({ container: { Config: { Labels: { "com.supabase.cli.project": "other" } }, State: { Running: true } }, state: EMPTY });
  assert.throws(() => preState(true, "/w", foreign.deps), /not labelled as project/);
  assert.deepEqual(foreign.calls, ["inspect"]);
});

test("db:types --check never writes: a difference throws and leaves the file as it was", () => {
  const dir = mkdtempSync(join(tmpdir(), "terroir-types-"));
  try {
    const target = join(dir, "database.ts");
    writeFileSync(target, "committed");
    assert.throws(() => finishTypes({ check: true, target, artifact: "regenerated", name: "database.ts" }), /--check FAILED/);
    assert.equal(readFileSync(target, "utf8"), "committed");
    assert.match(finishTypes({ check: true, target, artifact: "committed", name: "database.ts" }), /--check ok/);
    assert.match(finishTypes({ check: false, target, artifact: "regenerated", name: "database.ts" }), /wrote/);
    assert.equal(readFileSync(target, "utf8"), "regenerated");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a missing Docker object is recognised in both daemon wordings, and nothing else is", () => {
  assert.ok(isMissingObject("Error: No such network: terroir-rebuild-local-loopback"));
  assert.ok(isMissingObject("Error response from daemon: network terroir-rebuild-local-loopback not found"));
  assert.ok(isMissingObject("Error response from daemon: No such container: supabase_db_x"));
  assert.ok(!isMissingObject("failed to connect to the docker API at unix:///var/run/docker.sock"));
  assert.ok(!isMissingObject("Error response from daemon: permission denied, image not found in registry"));
});

test("sql-suites classifies every file under supabase/tests and rejects unknown modes", () => {
  assert.equal(parseSuiteArgs(["forward"]).mode, "forward");
  assert.equal(parseSuiteArgs(["rollback"]).mode, "rollback");
  assert.equal(parseSuiteArgs(["concurrency"]).mode, "concurrency");
  assert.equal(parseSuiteArgs(["inventory"]).mode, "inventory");
  assert.throws(() => parseSuiteArgs([]), /usage/);
  assert.throws(() => parseSuiteArgs(["--all"]), /usage/);
  assert.throws(() => parseSuiteArgs(["forward", "rollback"]), /usage/);
  const audit = auditSqlSuiteInventory();
  assert.deepEqual(audit.missing, []);
  assert.deepEqual(audit.unclassified, []);
  assert.ok(audit.totalFiles >= 50);
});

const DATA_MOUNT = [{ Type: "volume", Name: "supabase_db_terroir-rebuild-local", Source: "/var/lib/docker/volumes/x/_data", Destination: DATA_DIRECTORY }];

/** A container as docker inspect shows it, owning `endpoint` with the given bindings. */
function ownedContainer(endpoint, bindings, extra = {}, mounts = DATA_MOUNT) {
  return {
    Id: `id-${endpoint.name}`,
    Mounts: endpoint.volume ? mounts : [],
    Config: { Labels: { "com.supabase.cli.project": "terroir-rebuild-local" } },
    State: { Running: true, Paused: false, StartedAt: "2026-12-19T00:00:00Z" },
    NetworkSettings: { Networks: { [NETWORK]: { NetworkID: "net-1" } }, Ports: { [endpoint.port]: bindings, ...extra } },
  };
}

/** The project's data volume as `docker inspect --type volume` shows it (a CLI-made local volume). */
function projectVolume(over = {}) {
  return {
    Name: "supabase_db_terroir-rebuild-local", Driver: "local", Scope: "local", Options: null,
    Labels: { "com.supabase.cli.project": "terroir-rebuild-local" }, Mountpoint: "/var/lib/docker/volumes/x/_data", ...over,
  };
}

/** A kind-aware fake `docker inspect`: containers by name, and the data volume. */
function answering(container, volume = projectVolume()) {
  return (name, kind = "container") => (kind === "volume" ? (name === volume?.Name ? volume : null) : container(name));
}

function inspectWith(bindingsFor, volume) {
  return answering((name) => {
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name);
    return ownedContainer(endpoint, bindingsFor(endpoint));
  }, volume);
}

test("owned stack: exactly one 127.0.0.1 binding per endpoint is accepted and returns each container identity", () => {
  const identity = assertOwnedStack("net-1", inspectWith(({ hostPort }) => [{ HostIp: "127.0.0.1", HostPort: hostPort }]));
  assert.deepEqual(Object.keys(identity).sort(), OWNED_ENDPOINTS.map(({ name }) => name).sort());
  for (const { name, volume } of OWNED_ENDPOINTS) {
    assert.deepEqual(identity[name], { id: `id-${name}`, startedAt: "2026-12-19T00:00:00Z", ...(volume ? { volume } : {}) });
  }
  assert.equal(identity[OWNED_ENDPOINTS[0].name].volume, "supabase_db_terroir-rebuild-local");
});

test("owned stack: the database's data directory must be the project's own named volume", () => {
  const withMounts = (mounts) => answering((name) => {
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name);
    return ownedContainer(endpoint, [{ HostIp: "127.0.0.1", HostPort: endpoint.hostPort }], {}, mounts);
  });
  const cases = [
    [],
    [{ Type: "bind", Source: "/srv/other-cluster", Destination: DATA_DIRECTORY }],
    [{ Type: "volume", Name: "supabase_db_another-project", Destination: DATA_DIRECTORY }],
    [{ ...DATA_MOUNT[0] }, { Type: "volume", Name: "supabase_db_terroir-rebuild-local", Destination: DATA_DIRECTORY }],
    [{ ...DATA_MOUNT[0], Destination: "/var/lib/postgresql" }],
  ];
  for (const mounts of cases) {
    assert.throws(() => assertOwnedStack("net-1", withMounts(mounts)), /REFUSING: .* does not keep \/var\/lib\/postgresql\/data on the project's volume/);
  }
});

test("owned stack: the data volume must be this project's CLI-labelled local volume with no device or bind options", () => {
  const bound = ({ hostPort }) => [{ HostIp: "127.0.0.1", HostPort: hostPort }];
  const asked = [];
  const recording = inspectWith(bound);
  assertOwnedStack("net-1", (name, kind) => { asked.push(`${kind ?? "container"}:${name}`); return recording(name, kind); });
  assert.ok(asked.includes("volume:supabase_db_terroir-rebuild-local"), asked.join(" "));
  assert.doesNotThrow(() => assertOwnedStack("net-1", inspectWith(bound, projectVolume({ Options: {} }))));
  const cases = {
    "no volume": null,
    "no project label": projectVolume({ Labels: {} }),
    "null labels": projectVolume({ Labels: null }),
    "another project's label": projectVolume({ Labels: { "com.supabase.cli.project": "another-project" } }),
    "another driver": projectVolume({ Driver: "nfs" }),
    "a bind of a host directory": projectVolume({ Options: { type: "none", o: "bind", device: "/srv/other-cluster" } }),
    "a device": projectVolume({ Options: { device: "/dev/sdb1", type: "ext4" } }),
    "any other option": projectVolume({ Options: { size: "10G" } }),
    "options that are not an object": projectVolume({ Options: "bind" }),
  };
  for (const [label, volume] of Object.entries(cases)) {
    const inspect = answering(inspectWith(bound), volume ?? { Name: "none" });
    assert.throws(() => assertOwnedStack("net-1", inspect), /REFUSING: .*volume supabase_db_terroir-rebuild-local/, label);
  }
});

test("history: read only through the reader pinned to the inspected container id, never by name", () => {
  const migrations = [];
  assert.throws(() => assertHistoryMatches(migrations), /REFUSING: the history check needs the reader pinned/);
  const calls = [];
  const exec = (args, input, container) => { calls.push({ args, container }); return "[]"; };
  const id = "a".repeat(64);
  assertHistoryMatches(migrations, pinnedQuery({ containers: { [OWNED_ENDPOINTS[0].name]: { id } } }, exec), () => {});
  assert.equal(calls.length, 1);
  assert.equal(calls[0].container, id);
  assert.match(calls[0].args.join(" "), /supabase_migrations\.schema_migrations/);
  assert.throws(() => pinnedQuery({ containers: { [OWNED_ENDPOINTS[0].name]: { id: "supabase_db_terroir-rebuild-local" } } }, exec), /REFUSING/);
});

test("owned stack: an IPv6-only binding is refused", () => {
  assert.throws(() => assertOwnedStack("net-1", inspectWith(({ hostPort }) => [{ HostIp: "::1", HostPort: hostPort }])),
    /REFUSING: .* with the one binding 127\.0\.0\.1:5832[12]/);
});

test("owned stack: dual-stack, wildcard, wrong-port and extra bindings are refused", () => {
  const cases = [
    ({ hostPort }) => [{ HostIp: "127.0.0.1", HostPort: hostPort }, { HostIp: "::1", HostPort: hostPort }],
    ({ hostPort }) => [{ HostIp: "0.0.0.0", HostPort: hostPort }],
    ({ hostPort }) => [{ HostIp: "", HostPort: hostPort }],
    () => [{ HostIp: "127.0.0.1", HostPort: "54321" }],
    () => [],
  ];
  for (const bindings of cases) assert.throws(() => assertOwnedStack("net-1", inspectWith(bindings)), /REFUSING/);
  const extra = answering((name) => {
    const endpoint = OWNED_ENDPOINTS.find((candidate) => candidate.name === name);
    return ownedContainer(endpoint, [{ HostIp: "127.0.0.1", HostPort: endpoint.hostPort }], { "9999/tcp": [{ HostIp: "127.0.0.1", HostPort: "9999" }] });
  });
  assert.throws(() => assertOwnedStack("net-1", extra), /REFUSING/);
  assert.throws(() => assertOwnedStack("net-2", inspectWith(({ hostPort }) => [{ HostIp: "127.0.0.1", HostPort: hostPort }])), /REFUSING/);
});
