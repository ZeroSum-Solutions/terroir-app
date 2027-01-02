// The SQL text of the legacy live helper (./legacy-live.ts): pure builders with no
// database and no environment, so they are tested in plain vitest
// (./legacy-live-sql.test.ts, ./legacy-live-session.test.ts).
//
// A legacy suite arranges synthetic rows in tables the shared fixture does not own
// (a corpus row, a legacy wine, an audit row). It hands each set to the helper with
// the table, its key column and the rows. Identifiers are checked against a closed
// pattern and values are written as SQL literals, so a suite never passes SQL text.
//
// The cleanup contract: the helper deletes only rows this run inserted, or rows that
// are exact twins of rows it is about to insert (a run stopped before its cleanup).
// - The key must be unique in its table (./legacy-live-catalog), so `key IN (...)`
//   names exactly the tracked rows.
// - A twin is a whole-row match: every column of the held row equals the row the
//   insert would produce, the columns the suite did not set at their defaults. A row
//   that only shares a key refuses the insert, and nothing is written. Twins are
//   adopted (tracked, not rewritten), so cleanup's delete is the only DELETE.
// - A tracked row is deleted only when no row of a referencing table points at it, so
//   a delete never cascades or nulls a reference; referencing tables are recounted.
//   The one exception is a row that a trigger wrote from the tracked row (WRITTEN_BY_TRIGGER).

import type { LegacyReference } from "./legacy-live-catalog";
import { sqlLiteral } from "./pilot-fresh-sql";

export type LegacySqlValue = string | number | boolean | null;
export type LegacyRow = Readonly<Record<string, LegacySqlValue>>;

/** One insert the helper made: the table, its unique key, the keys it holds and the foreign keys into it. */
export type LegacyTracked = { table: string; key: string; keys: LegacySqlValue[]; references: LegacyReference[] };

/** Prefix of the error cleanup raises when a tracked row is still there. */
export const LEGACY_LEFTOVER_MARKER = "LEGACY_LIVE_LEFTOVER";
/** Raised in the insert transaction when a held key's row is not an exact twin. */
export const LEGACY_NOT_TWIN_MARKER = "LEGACY_LIVE_NOT_TWIN";
/** Raised in the cleanup transaction when a referencing row points at a tracked row. */
export const LEGACY_REFERENCED_MARKER = "LEGACY_LIVE_REFERENCED";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;
const GUARD_TAG = "$legacy_live_guard$";
/** The staging table of one insert; ON COMMIT DROP, in the owner session's own temp schema. */
const STAGE = "pg_temp.legacy_live_rows";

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
  // Cleanup writes the keys into its guard blocks; a key carrying the quote tag would make
  // that cleanup refuse after the row was written, so it is refused here, before any write.
  if (keys.some((value) => value.includes(GUARD_TAG))) {
    throw new Error(`REFUSING: a value of the key column ${key} carries the helper's guard quote tag; nothing was written.`);
  }
  return columns;
}

/** A DO block that raises `message` when `condition` holds; refuses text that could end its quote. */
function guardBlock(condition: string, message: string): string {
  if (condition.includes(GUARD_TAG) || message.includes(GUARD_TAG)) {
    throw new Error("REFUSING: a value carries the helper's guard quote tag.");
  }
  return `DO ${GUARD_TAG}
BEGIN
  IF ${condition} THEN
    RAISE EXCEPTION ${sqlLiteral(message.replace(/%/g, "%%"))};
  END IF;
END
${GUARD_TAG};`;
}

const keyList = (keys: readonly LegacySqlValue[]) => keys.map(legacyValue).join(", ");

/** One line, `held|<n>`: how many keys of this set a row already holds (an earlier run's twins, or a conflict). */
export function buildLegacyHeldCountSql(table: string, key: string, rows: readonly LegacyRow[]): string {
  legacyColumns(key, rows);
  return `SELECT 'held|' || count(*) FROM ${legacyTable(table)} WHERE ${legacyIdentifier(key)} IN (${keyList(rows.map((row) => row[key]))})`;
}

/**
 * One owner transaction (no BEGIN or COMMIT: the owner session wraps it). The rows are
 * staged in a temp table shaped LIKE the target with its defaults, so each staged row
 * is exactly what the insert would produce. A held key whose whole row differs from its
 * staged row raises, which rolls everything back. Rows whose key is not held are then
 * inserted; held keys are exact twins and are adopted as they are.
 *
 * Limits: a volatile default (now(), gen_random_uuid()) or a trigger that rewrites a
 * row makes an earlier run's row differ, so it is refused rather than adopted. A column
 * default that calls nextval() advances its sequence when the row is staged.
 */
export function buildLegacyInsertSql(table: string, key: string, rows: readonly LegacyRow[]): string {
  const columns = legacyColumns(key, rows);
  const target = legacyTable(table);
  const k = legacyIdentifier(key);
  const list = columns.map(legacyIdentifier).join(", ");
  const values = rows.map((row) => `(${columns.map((column) => legacyValue(row[column])).join(", ")})`).join(",\n  ");
  return `
CREATE TEMP TABLE legacy_live_rows (LIKE ${target} INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING IDENTITY) ON COMMIT DROP;
INSERT INTO ${STAGE} (${list}) VALUES
  ${values};
${guardBlock(
    `EXISTS (SELECT 1 FROM ${target} t JOIN ${STAGE} s ON t.${k} = s.${k} WHERE to_jsonb(t) IS DISTINCT FROM to_jsonb(s))`,
    `${LEGACY_NOT_TWIN_MARKER}: a row of ${target} holds a key this run inserts and is not an exact twin of it; nothing was written`,
  )}
INSERT INTO ${target} (${list})
SELECT ${list} FROM ${STAGE} s WHERE NOT EXISTS (SELECT 1 FROM ${target} t WHERE t.${k} = s.${k});
`.trim();
}

const referencing = (ref: LegacyReference, keys: readonly LegacySqlValue[]) =>
  `${ref.table} WHERE ${legacyIdentifier(ref.column)} IN (${keyList(keys)})`;

/**
 * Tables that only a trigger writes, at most one row from each tracked row and under its key (0223). Such a row is
 * this run's own, and its foreign key deletes it with the tracked row. The recount after the delete looks for it too.
 * The single words that the same trigger keeps in `xwines_words` belong to no row and stay. No search finds them alone.
 */
const WRITTEN_BY_TRIGGER: ReadonlySet<string> = new Set(['"member_internal"."xwines_entries"']);

/** The foreign keys whose rows somebody else may have written: one such row stops the cleanup. */
const heldBy = (entry: LegacyTracked) => entry.references.filter((ref) => !WRITTEN_BY_TRIGGER.has(ref.table));

/** The tracked inserts into the referencing table `ref.table`, whose own rows cleanup deletes first. */
const trackedRowsOf = (ref: LegacyReference, tracked: readonly LegacyTracked[]) =>
  tracked.filter((entry) => `"public".${legacyTable(entry.table).slice("public.".length)}` === ref.table);

/**
 * Before cleanup, one `ref|<table>.<column>|<n>` line per foreign key into a tracked
 * table: the rows that point at a tracked row, leaving out rows the helper itself
 * tracks (they are deleted first). Empty when no tracked table is referenced.
 */
export function buildLegacyReferenceCountSql(tracked: readonly LegacyTracked[]): string {
  return tracked.flatMap((entry) => heldBy(entry).map((ref) => {
    const own = trackedRowsOf(ref, tracked)
      .map((child) => ` AND NOT COALESCE(${legacyIdentifier(child.key)} IN (${keyList(child.keys)}), false)`).join("");
    return `SELECT ${sqlLiteral(`ref|${ref.table}.${ref.column}`)} || '|' || count(*) FROM ${referencing(ref, entry.keys)}${own}`;
  })).join("\nUNION ALL\n");
}

/** Refuses cleanup when a referencing row points at a tracked row, or when the answer is short. */
export function assertNoLegacyReferences(lines: readonly string[], tracked: readonly LegacyTracked[]): void {
  const expected = tracked.flatMap(heldBy).length;
  if (lines.length !== expected) throw new Error(`REFUSING: expected ${expected} reference count line(s), got ${lines.length}; nothing was deleted.`);
  const held = lines.filter((line) => !/\|0$/.test(line));
  if (held.length > 0) {
    throw new Error(`REFUSING: rows outside this run point at tracked rows (${held.join(", ")}); deleting would cascade into them, so nothing was deleted.`);
  }
}

/**
 * Deletes every tracked key, the latest insert first, so a child row goes before its
 * parent. Before each delete a guard raises if any row of a referencing table still
 * points at a tracked row; the raise rolls the whole cleanup back.
 */
export function buildLegacyDeleteSql(tracked: readonly LegacyTracked[]): string {
  return [...tracked].reverse()
    .flatMap((entry) => [
      ...heldBy(entry).map((ref) => guardBlock(
        `EXISTS (SELECT 1 FROM ${referencing(ref, entry.keys)})`,
        `${LEGACY_REFERENCED_MARKER}: ${ref.table}.${ref.column} points at a tracked row of ${legacyTable(entry.table)}; nothing was deleted`,
      )),
      `DELETE FROM ${legacyTable(entry.table)} WHERE ${legacyIdentifier(entry.key)} IN (${keyList(entry.keys)});`,
    ])
    .join("\n");
}

/**
 * A read that counts, per insert, the tracked keys still present (`tracked|...`) and,
 * per foreign key into it, the rows that point at those keys (`ref|...`). It is built
 * from the tracked list, not from the delete text, so a delete that was skipped or
 * narrowed shows here.
 */
export function buildLegacyLeftoverSql(tracked: readonly LegacyTracked[]): string {
  return tracked
    .flatMap(({ table, key, keys, references }) => [
      `SELECT ${sqlLiteral(`tracked|${legacyTable(table)}`)} || '|' || count(*) FROM ${legacyTable(table)} WHERE ${legacyIdentifier(key)} IN (${keyList(keys)})`,
      ...references.map((ref) => `SELECT ${sqlLiteral(`ref|${ref.table}.${ref.column}`)} || '|' || count(*) FROM ${referencing(ref, keys)}`),
    ])
    .join("\nUNION ALL\n");
}

/** Reads the leftover lines; throws with every table that still holds a tracked or referencing row. */
export function assertNoLegacyLeftovers(lines: readonly string[], tracked: readonly LegacyTracked[]): void {
  const expected = tracked.length + tracked.flatMap((entry) => entry.references).length;
  if (lines.length !== expected) {
    throw new Error(`${LEGACY_LEFTOVER_MARKER}: expected ${expected} count line(s), got ${lines.length}.`);
  }
  const left = lines.filter((line) => !/\|0$/.test(line));
  if (left.length > 0) throw new Error(`${LEGACY_LEFTOVER_MARKER}: rows remain after cleanup: ${left.join(", ")}.`);
}
