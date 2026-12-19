// The ordered forward migration list and the one-transaction apply step.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { topLevelStatementHeads } from "./sql-statements.mjs";

const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// A statement that opens, ends or splits a transaction (and PREPARE, which only
// PREPARE TRANSACTION needs here) would split a file from its history row, which
// share one `psql -1` transaction.
const TRANSACTION_HEADS = new Set(["abort", "begin", "commit", "end", "prepare", "release", "rollback", "savepoint", "start"]);
const IDENT_START = /[\p{L}_]/u;
const IDENT_PART = /[\p{L}\p{N}_$]/u;
const TAG_PART = /[\p{L}\p{N}_]/u;

function quotedEnd(sql, i, quote, backslashEscapes) {
  for (let j = i + 1; j < sql.length; j += 1) {
    if (backslashEscapes && sql[j] === "\\") { j += 1; continue; }
    if (sql[j] !== quote) continue;
    if (sql[j + 1] !== quote) return j + 1;
    j += 1;
  }
  throw new Error(`unterminated ${quote === "'" ? "string" : "quoted identifier"}`);
}

function blockCommentEnd(sql, i) {
  let depth = 0;
  for (let j = i; j < sql.length;) {
    if (sql.startsWith("/*", j)) { depth += 1; j += 2; continue; }
    if (sql.startsWith("*/", j)) { depth -= 1; j += 2; if (depth === 0) return j; continue; }
    j += 1;
  }
  throw new Error("unterminated block comment");
}

/** Index just past a dollar-quoted body that opens at `i`, or -1 when `$` opens none ($1, x$y). */
function dollarQuoteEnd(sql, i) {
  if (IDENT_PART.test(sql[i - 1] ?? " ")) return -1;
  let j = i + 1;
  if (sql[j] !== "$") {
    if (!IDENT_START.test(sql[j] ?? "")) return -1;
    while (j < sql.length && TAG_PART.test(sql[j])) j += 1;
    if (sql[j] !== "$") return -1;
  }
  const tag = sql.slice(i, j + 1);
  const close = sql.indexOf(tag, j + 1);
  if (close === -1) throw new Error(`unterminated dollar quote ${tag}`);
  return close + tag.length;
}

/**
 * What in a SQL file would break the one transaction `psql -1` runs it in, as
 * "line N: <keyword or meta-command>" entries (empty when none). A small lexer
 * skips -- and nested block comments, '' strings (backslash escapes only in E''),
 * quoted identifiers and dollar-quoted bodies, then reports (a) every top-level
 * statement whose first keyword is in TRANSACTION_HEADS and (b) every backslash
 * outside those spans: psql reads an unquoted backslash anywhere as a meta-command
 * (\q, \i, \!), and no SQL token holds one. PL/pgSQL BEGIN/END sits in a quoted
 * body and is never reported. A SQL-standard BEGIN ATOMIC body is reported
 * (fails closed); no migration uses one. Throws on an unterminated span.
 * @param {string} sql
 * @returns {string[]}
 */
export function transactionControlIn(sql) {
  const found = [];
  const lineAt = (index) => sql.slice(0, index).split("\n").length;
  let head = null;
  let headAt = 0;
  const endStatement = () => {
    if (TRANSACTION_HEADS.has(head)) found.push(`line ${lineAt(headAt)}: ${head}`);
    head = null;
  };
  for (let i = 0; i < sql.length;) {
    const ch = sql[i];
    // A line comment ends at LF or CR, as in the PostgreSQL and psql lexers.
    if (ch === "-" && sql[i + 1] === "-") { while (i < sql.length && sql[i] !== "\n" && sql[i] !== "\r") i += 1; continue; }
    if (ch === "/" && sql[i + 1] === "*") { i = blockCommentEnd(sql, i); continue; }
    if (/\s/.test(ch)) { i += 1; continue; }
    if (ch === ";") { endStatement(); i += 1; continue; }
    if (ch === "\\") {
      found.push(`line ${lineAt(i)}: psql meta-command ${/^\\\S*/.exec(sql.slice(i))[0]}`);
      while (i < sql.length && sql[i] !== "\n") i += 1;
      continue;
    }
    if (head === null) { head = ""; headAt = i; }
    if (IDENT_START.test(ch) && !IDENT_PART.test(sql[i - 1] ?? " ")) {
      let j = i;
      while (j < sql.length && IDENT_PART.test(sql[j])) j += 1;
      const word = sql.slice(i, j).toLowerCase();
      if (headAt === i) head = word;
      // E'...' takes backslash escapes; the other prefixes (B, X, N, U&) do not.
      i = sql[j] === "'" ? quotedEnd(sql, j, "'", word === "e") : j;
      continue;
    }
    if (ch === "'" || ch === '"') { i = quotedEnd(sql, i, ch, false); continue; }
    if (ch === "$") {
      const end = dollarQuoteEnd(sql, i);
      if (end !== -1) { i = end; continue; }
    }
    i += 1;
  }
  endStatement();
  return found;
}

/**
 * Validates every file name, symlink and transaction statement and reads the SQL
 * once, so nothing can fail after a teardown and the text applied is the text
 * checked.
 * @returns {{ version: string, name: string, file: string, sql: string }[]}
 */
export function forwardMigrations(directory) {
  const entries = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.name.endsWith(".sql"))
    .sort((left, right) => (left.name < right.name ? -1 : 1));
  const migrations = [];
  for (const entry of entries) {
    const { name } = entry;
    if (!entry.isFile()) throw new Error(`REFUSING: migration ${name} is not a regular file (a symlink or directory).`);
    const match = name.match(FILE);
    if (!match) throw new Error(`REFUSING: unexpected migration file name ${name}.`);
    const file = resolve(directory, name);
    const sql = readFileSync(file, "utf8");
    const control = scannedTransactionControl(sql, name);
    if (control.length) {
      throw new Error(`REFUSING: migration ${name} has a top-level transaction statement or psql meta-command (${control.join("; ")}); it runs inside one psql -1 transaction with its history row.`);
    }
    const migration = { version: match[1], name: match[2], file, sql };
    // Checked here, before any lock or teardown, so a collision never costs a database.
    historyTag(migration);
    // The history row follows the file on the same stdin stream; COPY FROM STDIN would read it as data.
    // The Supabase CLI runs a file outside an explicit transaction block, where Postgres
    // refuses a top-level LOCK; inside a DO block or function body it is accepted.
    // A per-statement directive would end a DO-block lock with its statement and leave a partial file on failure.
    if (/transaction\s*=\s*false/i.test(sql)) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} opts out of one transaction per file.`);
    if (statementHeads(migration).includes("lock")) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} has a top-level LOCK statement; put it in a DO block so the Supabase CLI can apply the file (safe only while the runner applies the file as one transaction).`);
    if (/\bcopy\b[\s\S]*?\bfrom\s+stdin\b/i.test(withoutComments(sql))) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} uses COPY ... FROM STDIN, which would swallow its history row.`);
    migrations.push(migration);
  }
  const versions = migrations.map((migration) => migration.version);
  if (new Set(versions).size !== versions.length) throw new Error("REFUSING: duplicate migration versions.");
  if (migrations.length === 0) throw new Error("REFUSING: no migrations found.");
  return migrations;
}

/** transactionControlIn, with an unterminated span reported as a refusal that names the file. */
function scannedTransactionControl(sql, file) {
  try {
    return transactionControlIn(sql);
  } catch (error) {
    throw new Error(`REFUSING: migration ${file} could not be scanned: ${error.message}.`);
  }
}

/** SQL with comments blanked, so a comment can neither hide COPY ... FROM STDIN nor trip the check. */
export function withoutComments(sql) {
  return sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ");
}

function statementHeads(migration) {
  try {
    return topLevelStatementHeads(migration.sql);
  } catch (error) {
    throw new Error(`REFUSING: migration ${migration.version}_${migration.name} could not be scanned: ${error.message}.`);
  }
}

export const HISTORY_TABLE_SQL = `create schema if not exists supabase_migrations;
create table if not exists supabase_migrations.schema_migrations (
  version text not null primary key,
  statements text[],
  name text
);`;

// Default privileges a hand-applied migration run must not inherit: new public
// objects would otherwise grant CRUD/EXECUTE to anon and authenticated.
export const DEFAULT_PRIVILEGE_REVOKES = `alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;`;

export const DEFAULT_ACL_QUERY = `select coalesce(string_agg(defaclobjtype::text || ':' || array_to_string(defaclacl, ','), ' | ' order by defaclobjtype::text), 'none')
from pg_default_acl where defaclrole = 'postgres'::regrole and defaclnamespace = 'public'::regnamespace`;

const TAG_PREFIX = "terroir_migration_";

/**
 * Dollar-quote tag for a file's text in its history row. A file that contains the
 * tag prefix anywhere is refused: that also covers text ending in a partial tag,
 * which the appended closing tag would otherwise complete.
 */
export function historyTag(migration) {
  const tag = `$${TAG_PREFIX}${migration.version}$`;
  if (migration.sql.includes(TAG_PREFIX)) throw new Error(`REFUSING: migration ${migration.version}_${migration.name} contains the history quote tag prefix ${TAG_PREFIX}.`);
  return tag;
}

/**
 * The history row for one file. `statements` holds the exact text applied, as
 * one element: the CLI splits with its own parser, and a hand-written splitter
 * would cut dollar-quoted bodies. assertHistoryMatches compares its md5.
 */
export function historyInsert(migration) {
  const tag = historyTag(migration);
  return `insert into supabase_migrations.schema_migrations (version, name, statements) values ('${migration.version}', '${migration.name}', array[${tag}${migration.sql}${tag}]);`;
}

/**
 * psql arguments and stdin that apply one file and record its history row in a
 * single transaction (-1): both commit or neither does. The row follows the file
 * on stdin (an argument is capped at 128 KiB); the leading newline closes a
 * trailing line comment.
 */
export function applyArgs(migration) {
  return { args: ["-1", "-f", "-"], input: `${migration.sql}\n;\n${historyInsert(migration)}\n` };
}

/** @param {(args: string[], input: string) => string} psql */
export function applyAll(migrations, psql, log = console.log) {
  const started = Date.now();
  for (const [index, migration] of migrations.entries()) {
    try {
      const { args, input } = applyArgs(migration);
      psql(args, input);
    } catch (error) {
      throw new Error(`migration ${migration.version}_${migration.name} failed (rolled back, unless the connection dropped after commit: check schema_migrations): ${error.message}`);
    }
    if ((index + 1) % 25 === 0 || index + 1 === migrations.length) {
      log(`applied ${index + 1}/${migrations.length} (through ${migration.version})`);
    }
  }
  return Date.now() - started;
}
