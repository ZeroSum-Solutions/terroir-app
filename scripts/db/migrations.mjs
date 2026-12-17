// The ordered forward migration list and the one-transaction apply step.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import { topLevelStatementHeads } from "./sql-statements.mjs";

const FILE = /^(\d{4})_([a-z0-9_]+)\.sql$/;
// A migration that ends or opens its own transaction would split the file from
// its history row, which share one `psql -1` transaction.
const TRANSACTION_CONTROL = /^\s*(commit|rollback|abort|start\s+transaction|begin(\s+transaction)?)\s*;/im;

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
    if (TRANSACTION_CONTROL.test(sql)) {
      throw new Error(`REFUSING: migration ${name} has a top-level transaction statement; it runs inside one psql -1 transaction with its history row.`);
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
