// The SQL text of the legacy live helper (./legacy-live.ts): pure builders with no
// database and no environment, so they are tested in plain vitest
// (./legacy-live-sql.test.ts).
//
// A legacy suite arranges synthetic rows in tables the shared fixture does not own
// (a corpus row, a legacy wine, an audit row). It hands each set to the helper with
// the table, its key column and the rows; the helper inserts them in the owner
// session and remembers the keys, and cleanup deletes exactly those keys and then
// counts them again in a separate read. Identifiers are checked against a closed
// pattern and values are written as SQL literals, so a suite never passes SQL text
// for a write.

import { sqlLiteral } from "./pilot-fresh-sql";

export type LegacySqlValue = string | number | boolean | null;
export type LegacyRow = Readonly<Record<string, LegacySqlValue>>;

/** One insert the helper made: the table, its key column and the keys it wrote. */
export type LegacyTracked = { table: string; key: string; keys: LegacySqlValue[] };

/** Prefix of the error cleanup raises when a tracked row is still there. */
export const LEGACY_LEFTOVER_MARKER = "LEGACY_LIVE_LEFTOVER";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** Tables a legacy suite may arrange rows in: the public schema only (Auth and scope rows belong to the fixture). */
export function legacyTable(table: string): string {
  const name = table.startsWith("public.") ? table.slice("public.".length) : table;
  if (!IDENTIFIER.test(name)) throw new Error(`REFUSING: ${JSON.stringify(table)} is not a plain public table name.`);
  return `public.${legacyIdentifier(name)}`;
}

/** A plain lower-case column or table name, quoted. */
export function legacyIdentifier(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`REFUSING: ${JSON.stringify(name)} is not a plain lower-case identifier.`);
  return `"${name}"`;
}

/** One value as a SQL literal; Postgres types it from the column it meets. */
export function legacyValue(value: LegacySqlValue): string {
  if (value === null) return "NULL";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`REFUSING: ${value} is not a finite number.`);
    return String(value);
  }
  if (typeof value === "string") return sqlLiteral(value);
  throw new Error(`REFUSING: a ${typeof value} is not a SQL value the helper writes.`);
}

/** Checks one insert set and returns its columns in the first row's order. */
export function legacyColumns(key: string, rows: readonly LegacyRow[]): string[] {
  if (rows.length === 0) throw new Error("REFUSING: an insert needs at least one row.");
  const columns = Object.keys(rows[0]);
  columns.forEach(legacyIdentifier);
  legacyIdentifier(key);
  if (!columns.includes(key)) throw new Error(`REFUSING: the key column ${key} is not set on the rows.`);
  const shape = [...columns].sort().join(",");
  for (const row of rows) {
    if (Object.keys(row).sort().join(",") !== shape) throw new Error("REFUSING: every row of one insert must set the same columns.");
    if (row[key] === null) throw new Error(`REFUSING: the key column ${key} is null on a row.`);
  }
  const keys = rows.map((row) => legacyValue(row[key]));
  if (new Set(keys).size !== keys.length) throw new Error(`REFUSING: the key column ${key} repeats a value.`);
  return columns;
}

const sameRow = (columns: string[], row: LegacyRow) =>
  `(${columns.map((column) => `${legacyIdentifier(column)} IS NOT DISTINCT FROM ${legacyValue(row[column])}`).join(" AND ")})`;

/**
 * Counts the rows that are exact twins of the ones about to be inserted: what a run
 * that was stopped before its cleanup left behind. A row that only shares a key is
 * not counted, and the insert then fails on it instead of replacing it.
 */
export function buildLegacyTwinCountSql(table: string, key: string, rows: readonly LegacyRow[]): string {
  const columns = legacyColumns(key, rows);
  return `SELECT count(*) FROM ${legacyTable(table)} WHERE ${rows.map((row) => sameRow(columns, row)).join("\n   OR ")}`;
}

/**
 * One owner transaction: delete the exact twins of these rows (see above), then insert
 * them. No BEGIN or COMMIT: the owner session wraps the body in its own transaction.
 */
export function buildLegacyInsertSql(table: string, key: string, rows: readonly LegacyRow[]): string {
  const columns = legacyColumns(key, rows);
  const target = legacyTable(table);
  const values = rows.map((row) => `(${columns.map((column) => legacyValue(row[column])).join(", ")})`).join(",\n  ");
  return `
DELETE FROM ${target} WHERE ${rows.map((row) => sameRow(columns, row)).join("\n   OR ")};
INSERT INTO ${target} (${columns.map(legacyIdentifier).join(", ")}) VALUES
  ${values};
`.trim();
}

const keyList = (keys: LegacySqlValue[]) => keys.map(legacyValue).join(", ");

/** Deletes every tracked key, the latest insert first, so a child row goes before its parent. */
export function buildLegacyDeleteSql(tracked: readonly LegacyTracked[]): string {
  return [...tracked].reverse()
    .map(({ table, key, keys }) => `DELETE FROM ${legacyTable(table)} WHERE ${legacyIdentifier(key)} IN (${keyList(keys)});`)
    .join("\n");
}

/**
 * A read that counts, per insert, the tracked keys still present: one `table|count`
 * line each. It is built from the tracked list, not from the delete text, so a delete
 * that was skipped or narrowed shows here.
 */
export function buildLegacyLeftoverSql(tracked: readonly LegacyTracked[]): string {
  return tracked
    .map(({ table, key, keys }) =>
      `SELECT ${sqlLiteral(legacyTable(table))} || '|' || count(*) FROM ${legacyTable(table)} WHERE ${legacyIdentifier(key)} IN (${keyList(keys)})`)
    .join("\nUNION ALL\n");
}

/** Reads the leftover lines; throws with every table that still holds a tracked row. */
export function assertNoLegacyLeftovers(lines: readonly string[], tracked: readonly LegacyTracked[]): void {
  if (lines.length !== tracked.length) {
    throw new Error(`${LEGACY_LEFTOVER_MARKER}: expected ${tracked.length} count line(s), got ${lines.length}.`);
  }
  const left = lines.filter((line) => !/\|0$/.test(line));
  if (left.length > 0) throw new Error(`${LEGACY_LEFTOVER_MARKER}: tracked rows remain after cleanup: ${left.join(", ")}.`);
}
