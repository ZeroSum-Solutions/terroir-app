// The ordered forward migration list and the one-transaction apply step.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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
    migrations.push({ version: match[1], name: match[2], file, sql });
  }
  const versions = migrations.map((migration) => migration.version);
  if (new Set(versions).size !== versions.length) throw new Error("REFUSING: duplicate migration versions.");
  if (migrations.length === 0) throw new Error("REFUSING: no migrations found.");
  return migrations;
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

/**
 * psql arguments that apply one file and record its history row in a single
 * transaction (-1): both commit or neither does.
 */
export function applyArgs(migration) {
  return ["-1", "-f", "-", "-c",
    `insert into supabase_migrations.schema_migrations (version, name) values ('${migration.version}', '${migration.name}')`];
}

/** @param {(args: string[], input: string) => string} psql */
export function applyAll(migrations, psql, log = console.log) {
  const started = Date.now();
  for (const [index, migration] of migrations.entries()) {
    try {
      psql(applyArgs(migration), migration.sql);
    } catch (error) {
      throw new Error(`migration ${migration.version}_${migration.name} failed (rolled back, unless the connection dropped after commit: check schema_migrations): ${error.message}`);
    }
    if ((index + 1) % 25 === 0 || index + 1 === migrations.length) {
      log(`applied ${index + 1}/${migrations.length} (through ${migration.version})`);
    }
  }
  return Date.now() - started;
}
