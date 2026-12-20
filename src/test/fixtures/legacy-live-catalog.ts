// Catalog reads of the legacy live helper (./legacy-live.ts): before any write the
// helper reads, in the owner session, whether the cleanup key is unique in its table
// and which foreign keys point at that table. Pure builders and parsers, tested in
// plain vitest (./legacy-live-sql.test.ts, ./legacy-live-session.test.ts).
//
// Every line a read returns carries a prefix and every answer is parsed fail-closed:
// an empty, short or unexpected answer is a refusal, never a pass.

import { sqlLiteral } from "./pilot-fresh-sql";

const IDENTIFIER = /^[a-z_][a-z0-9_]{0,62}$/;

/** A foreign key into a tracked table: the referencing table (quoted, schema-qualified) and its column. */
export type LegacyReference = { table: string; column: string };

/**
 * One line, `unique|<n>`: how many valid primary-key or unique indexes of `table` are
 * on exactly the one column `key`, with no predicate and no expression. Cleanup
 * deletes `WHERE key IN (...)`, which is exact only when the key is unique.
 * `table` is the quoted name from legacyTable.
 */
export function buildLegacyUniqueKeySql(table: string, key: string): string {
  return `SELECT 'unique|' || count(*)
FROM pg_index i
JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0] AND NOT a.attisdropped
WHERE i.indrelid = ${sqlLiteral(table)}::regclass
  AND (i.indisprimary OR i.indisunique)
  AND i.indisvalid AND i.indisready
  AND i.indnkeyatts = 1 AND i.indnatts = 1
  AND i.indpred IS NULL AND i.indexprs IS NULL
  AND a.attname = ${sqlLiteral(key)}`;
}

/** Refuses unless the answer is exactly one `unique|<n>` line with n at least 1. */
export function assertLegacyUniqueKey(lines: readonly string[], table: string, key: string): void {
  const match = lines.length === 1 ? /^unique\|(\d+)$/.exec(lines[0]) : null;
  if (!match || Number(match[1]) < 1) {
    throw new Error(
      `REFUSING: ${key} is not a primary key or a unique, non-partial index of ${table} `
      + `(catalog answer ${JSON.stringify(lines)}); cleanup by that key could delete rows this run did not insert. Nothing was written.`,
    );
  }
}

const columnsOf = (attnums: string, relid: string) =>
  `(SELECT string_agg(a.attname, ',' ORDER BY u.ord) FROM unnest(${attnums}) WITH ORDINALITY AS u(attnum, ord)
     JOIN pg_attribute a ON a.attrelid = ${relid} AND a.attnum = u.attnum)`;

/**
 * The foreign keys that point at `table`: one `fk|schema|table|columns|referenced columns`
 * line each, and one `fks|<n>` line with their number, so a dropped line shows.
 */
export function buildLegacyReferencesSql(table: string): string {
  const into = `con.contype = 'f' AND con.confrelid = ${sqlLiteral(table)}::regclass`;
  return `SELECT 'fk|' || n.nspname || '|' || c.relname || '|' || ${columnsOf("con.conkey", "con.conrelid")} || '|' || ${columnsOf("con.confkey", "con.confrelid")}
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE ${into}
UNION ALL
SELECT 'fks|' || count(*) FROM pg_constraint con WHERE ${into}`;
}

/**
 * Reads the foreign keys into `table`. Refuses (fail-closed) a malformed or incomplete
 * answer, a name that is not a plain identifier, a key of more than one column, and a
 * key that references any column but the cleanup key: the helper could then not prove
 * that deleting a tracked row leaves every referencing row alone.
 */
export function parseLegacyReferences(lines: readonly string[], table: string, key: string): LegacyReference[] {
  const counts = lines.filter((line) => line.startsWith("fks|"));
  const rows = lines.filter((line) => line.startsWith("fk|"));
  const declared = counts.length === 1 ? /^fks\|(\d+)$/.exec(counts[0]) : null;
  if (!declared || Number(declared[1]) !== rows.length || rows.length + 1 !== lines.length) {
    throw new Error(`REFUSING: the foreign-key read for ${table} is incomplete (${JSON.stringify(lines)}). Nothing was written.`);
  }
  const references = rows.map((line) => {
    const parts = line.split("|");
    const [, schema, relation, columns, referenced] = parts;
    if (parts.length !== 5 || ![schema, relation].every((name) => IDENTIFIER.test(name))) {
      throw new Error(`REFUSING: a foreign key into ${table} has a name the helper does not quote (${JSON.stringify(line)}). Nothing was written.`);
    }
    if (!IDENTIFIER.test(columns) || referenced !== key) {
      throw new Error(
        `REFUSING: "${schema}"."${relation}" (${columns}) references ${table} (${referenced}), not the cleanup key ${key} alone; `
        + "the helper could not prove a delete leaves it intact. Nothing was written.",
      );
    }
    return { table: `"${schema}"."${relation}"`, column: columns };
  });
  return references.sort((a, b) => `${a.table}.${a.column}`.localeCompare(`${b.table}.${b.column}`));
}
