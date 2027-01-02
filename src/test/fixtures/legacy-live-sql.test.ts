// @vitest-environment node
//
// The legacy live helper's pure parts: identifier and value checks, the SQL text it
// sends, the leftover check, and its refusal to start without the verified local
// target. No database.
import { describe, expect, it, vi } from "vitest";

import { openLegacyLive } from "./legacy-live";
import { assertLegacyUniqueKey, buildLegacyReferencesSql, buildLegacyUniqueKeySql, parseLegacyReferences } from "./legacy-live-catalog";
import {
  LEGACY_LEFTOVER_MARKER,
  LEGACY_NOT_TWIN_MARKER,
  assertNoLegacyLeftovers,
  assertNoLegacyReferences,
  buildLegacyDeleteSql,
  buildLegacyHeldCountSql,
  buildLegacyInsertSql,
  buildLegacyLeftoverSql,
  buildLegacyReferenceCountSql,
  legacyColumns,
  legacyIdentifier,
  legacyTable,
  legacyValue,
  type LegacyTracked,
} from "./legacy-live-sql";

const rows = [
  { wine_id: 7, name: "Synthetic O'Cuvee", country: null },
  { wine_id: 8, name: "Synthetic Cuvee", country: "Testland" },
];

describe("identifiers and values", () => {
  it("quotes plain lower-case names and keeps writes in the public schema", () => {
    expect(legacyIdentifier("wine_id")).toBe('"wine_id"');
    expect(legacyTable("xwines_catalog")).toBe('public."xwines_catalog"');
    expect(legacyTable("public.wines")).toBe('public."wines"');
    for (const bad of ["auth.users", "Wines", "wines; drop table x", 'a"b', "", "x".repeat(64), "scope grants"]) {
      expect(() => legacyTable(bad), bad).toThrow(/REFUSING/);
    }
    expect(() => legacyIdentifier("name--")).toThrow(/REFUSING/);
  });

  it("writes literals, never raw text", () => {
    expect(legacyValue("it's")).toBe("'it''s'");
    expect(legacyValue(12)).toBe("12");
    expect(legacyValue(1.5)).toBe("1.5");
    expect(legacyValue(true)).toBe("true");
    expect(legacyValue(null)).toBe("NULL");
    expect(() => legacyValue(Number.NaN)).toThrow(/REFUSING/);
    expect(() => legacyValue(Number.POSITIVE_INFINITY)).toThrow(/REFUSING/);
    expect(() => legacyValue({} as never)).toThrow(/REFUSING/);
  });

  it("refuses an insert set it could not clean up exactly", () => {
    expect(legacyColumns("wine_id", rows)).toEqual(["wine_id", "name", "country"]);
    expect(() => legacyColumns("wine_id", [])).toThrow(/at least one row/);
    expect(() => legacyColumns("id", rows)).toThrow(/key column id is not set/);
    expect(() => legacyColumns("wine_id", [rows[0], { wine_id: 9, name: "x" }])).toThrow(/same columns/);
    expect(() => legacyColumns("country", rows)).toThrow(/is null/);
    expect(() => legacyColumns("wine_id", [rows[0], { ...rows[1], wine_id: 7 }])).toThrow(/repeats/);
    expect(() => legacyColumns("wine_id", [{ wine_id: 1, "Bad Column": 2 }])).toThrow(/REFUSING/);
  });

  it("refuses a key value that carries the guard's quote tag when the insert is checked, not first at cleanup", () => {
    const tagged = [{ code: "k$legacy_live_guard$1", name: "x" }];
    expect(() => legacyColumns("code", tagged)).toThrow(/key column code carries the helper's guard quote tag/);
    expect(() => buildLegacyInsertSql("xwines_catalog", "code", tagged)).toThrow(/guard quote tag/);
    expect(() => buildLegacyHeldCountSql("xwines_catalog", "code", tagged)).toThrow(/guard quote tag/);
    // Only the key goes into cleanup's guards: another column may carry the text.
    expect(legacyColumns("code", [{ code: "k-1", name: "$legacy_live_guard$" }])).toEqual(["code", "name"]);
  });
});

describe("the SQL the helper sends", () => {
  it("adopts only whole-row twins: a held key whose row differs raises before anything is written", () => {
    const sql = buildLegacyInsertSql("xwines_catalog", "wine_id", rows);
    expect(sql).toBe(`CREATE TEMP TABLE legacy_live_rows (LIKE public."xwines_catalog" INCLUDING DEFAULTS INCLUDING GENERATED INCLUDING IDENTITY) ON COMMIT DROP;
INSERT INTO pg_temp.legacy_live_rows ("wine_id", "name", "country") VALUES
  (7, 'Synthetic O''Cuvee', NULL),
  (8, 'Synthetic Cuvee', 'Testland');
DO $legacy_live_guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public."xwines_catalog" t JOIN pg_temp.legacy_live_rows s ON t."wine_id" = s."wine_id" WHERE to_jsonb(t) IS DISTINCT FROM to_jsonb(s)) THEN
    RAISE EXCEPTION 'LEGACY_LIVE_NOT_TWIN: a row of public."xwines_catalog" holds a key this run inserts and is not an exact twin of it; nothing was written';
  END IF;
END
$legacy_live_guard$;
INSERT INTO public."xwines_catalog" ("wine_id", "name", "country")
SELECT "wine_id", "name", "country" FROM pg_temp.legacy_live_rows s WHERE NOT EXISTS (SELECT 1 FROM public."xwines_catalog" t WHERE t."wine_id" = s."wine_id");`);
    // No statement of its own ends the owner session's transaction.
    expect(sql).not.toMatch(/^\s*(?:BEGIN|COMMIT|ROLLBACK|END|ABORT)\s*;/im);
    expect(buildLegacyHeldCountSql("xwines_catalog", "wine_id", rows))
      .toBe(`SELECT 'held|' || count(*) FROM public."xwines_catalog" WHERE "wine_id" IN (7, 8)`);
  });

  it("never sends a DELETE while inserting, even for a row that sets only its key", () => {
    // The round-1 probe: a key-only row once produced a key-only DELETE.
    const sql = buildLegacyInsertSql("xwines_catalog", "wine_id", [{ wine_id: 1 }]);
    expect(sql).not.toMatch(/\bDELETE\b/i);
    expect(sql.split("\n")[0]).not.toBe(`DELETE FROM public."xwines_catalog" WHERE ("wine_id" IS NOT DISTINCT FROM 1);`);
    // The twin test is the whole row (to_jsonb), never the set columns.
    expect(sql).toContain("WHERE to_jsonb(t) IS DISTINCT FROM to_jsonb(s)");
    expect(sql.indexOf(LEGACY_NOT_TWIN_MARKER)).toBeLessThan(sql.indexOf(`INSERT INTO public."xwines_catalog"`));
  });

  const vintages = { table: '"public"."xwines_vintages"', column: "wine_id" };
  const tracked: LegacyTracked[] = [
    { table: "xwines_catalog", key: "wine_id", keys: [7], references: [vintages] },
    { table: "producer_backfill_audit", key: "id", keys: ["a-1", "a-2"], references: [] },
  ];

  it("refuses a value that carries the guard's quote tag", () => {
    expect(() => buildLegacyDeleteSql([{ table: "xwines_catalog", key: "name", keys: ["a$legacy_live_guard$b"], references: [vintages] }]))
      .toThrow(/guard quote tag/);
  });

  it("deletes the latest insert first, by tracked key only, each delete behind its reference guard", () => {
    expect(buildLegacyDeleteSql(tracked)).toBe([
      `DELETE FROM public."producer_backfill_audit" WHERE "id" IN ('a-1', 'a-2');`,
      "DO $legacy_live_guard$",
      "BEGIN",
      `  IF EXISTS (SELECT 1 FROM "public"."xwines_vintages" WHERE "wine_id" IN (7)) THEN`,
      `    RAISE EXCEPTION 'LEGACY_LIVE_REFERENCED: "public"."xwines_vintages".wine_id points at a tracked row of public."xwines_catalog"; nothing was deleted';`,
      "  END IF;",
      "END",
      "$legacy_live_guard$;",
      `DELETE FROM public."xwines_catalog" WHERE "wine_id" IN (7);`,
    ].join("\n"));
    expect(buildLegacyDeleteSql([])).toBe("");
  });

  it("counts referencing rows before cleanup, leaving out rows the helper tracks itself", () => {
    expect(buildLegacyReferenceCountSql(tracked))
      .toBe(`SELECT 'ref|"public"."xwines_vintages".wine_id' || '|' || count(*) FROM "public"."xwines_vintages" WHERE "wine_id" IN (7)`);
    const withChild: LegacyTracked[] = [...tracked, { table: "xwines_vintages", key: "id", keys: [70], references: [] }];
    expect(buildLegacyReferenceCountSql(withChild)).toContain(`AND NOT COALESCE("id" IN (70), false)`);
    expect(buildLegacyReferenceCountSql(tracked.slice(1))).toBe("");
    expect(() => assertNoLegacyReferences(['ref|"public"."xwines_vintages".wine_id|0'], tracked)).not.toThrow();
    expect(() => assertNoLegacyReferences(['ref|"public"."xwines_vintages".wine_id|3'], tracked)).toThrow(/REFUSING: rows outside this run/);
    expect(() => assertNoLegacyReferences([], tracked)).toThrow(/expected 1 reference count line/);
  });

  it("recounts every tracked insert and every referencing table from the tracked list", () => {
    expect(buildLegacyLeftoverSql(tracked)).toBe([
      `SELECT 'tracked|public."xwines_catalog"' || '|' || count(*) FROM public."xwines_catalog" WHERE "wine_id" IN (7)`,
      "UNION ALL",
      `SELECT 'ref|"public"."xwines_vintages".wine_id' || '|' || count(*) FROM "public"."xwines_vintages" WHERE "wine_id" IN (7)`,
      "UNION ALL",
      `SELECT 'tracked|public."producer_backfill_audit"' || '|' || count(*) FROM public."producer_backfill_audit" WHERE "id" IN ('a-1', 'a-2')`,
    ].join("\n"));
  });

  it("lets a row that a trigger wrote from a tracked row go with it, and still looks for it afterwards", () => {
    const written = { table: '"member_internal"."xwines_entries"', column: "entry_id" };
    const both: LegacyTracked[] = [{ ...tracked[0], references: [written, vintages] }];
    // Before and during the delete only the other table can hold the row back.
    expect(buildLegacyReferenceCountSql(both)).toBe(buildLegacyReferenceCountSql(tracked.slice(0, 1)));
    expect(buildLegacyDeleteSql(both)).toBe(buildLegacyDeleteSql(tracked.slice(0, 1)));
    expect(() => assertNoLegacyReferences(['ref|"public"."xwines_vintages".wine_id|0'], both)).not.toThrow();
    expect(() => assertNoLegacyReferences(['ref|"public"."xwines_vintages".wine_id|1'], both)).toThrow(/REFUSING: rows outside this run/);
    expect(buildLegacyLeftoverSql(both)).toContain(`count(*) FROM "member_internal"."xwines_entries" WHERE "entry_id" IN (7)`);
    const left = ['tracked|public."xwines_catalog"|0', 'ref|"member_internal"."xwines_entries".entry_id|1', 'ref|"public"."xwines_vintages".wine_id|0'];
    expect(() => assertNoLegacyLeftovers(left, both)).toThrow(LEGACY_LEFTOVER_MARKER);
    expect(() => assertNoLegacyLeftovers([left[0], left[2]], both)).toThrow(/expected 3 count line/);
  });

  it("passes only when every tracked and referencing count is zero", () => {
    const zero = ['tracked|public."xwines_catalog"|0', 'ref|"public"."xwines_vintages".wine_id|0', 'tracked|public."producer_backfill_audit"|0'];
    expect(() => assertNoLegacyLeftovers(zero, tracked)).not.toThrow();
    expect(() => assertNoLegacyLeftovers([zero[0], zero[1], 'tracked|public."producer_backfill_audit"|2'], tracked))
      .toThrow(new RegExp(`${LEGACY_LEFTOVER_MARKER}: rows remain after cleanup: tracked\\|public."producer_backfill_audit"\\|2`));
    expect(() => assertNoLegacyLeftovers([zero[0], 'ref|"public"."xwines_vintages".wine_id|1', zero[2]], tracked)).toThrow(LEGACY_LEFTOVER_MARKER);
    // A missing line is a failure, never a pass.
    expect(() => assertNoLegacyLeftovers(zero.slice(1), tracked)).toThrow(/expected 3 count line/);
  });
});

describe("catalog reads before any write", () => {
  it("asks for a valid, single-column, non-partial unique index on the key and accepts only a positive answer", () => {
    const sql = buildLegacyUniqueKeySql('public."xwines_catalog"', "wine_id");
    expect(sql).toContain(`i.indrelid = 'public."xwines_catalog"'::regclass`);
    expect(sql).toMatch(/i\.indisprimary OR i\.indisunique/);
    expect(sql).toMatch(/i\.indpred IS NULL AND i\.indexprs IS NULL/);
    expect(sql).toMatch(/i\.indnkeyatts = 1 AND i\.indnatts = 1/);
    expect(sql).toContain("a.attname = 'wine_id'");
    expect(() => assertLegacyUniqueKey(["unique|1"], 'public."xwines_catalog"', "wine_id")).not.toThrow();
    for (const answer of [["unique|0"], ["0"], [], ["unique|1", "unique|1"], ["unique|"]]) {
      expect(() => assertLegacyUniqueKey(answer, 'public."producer_backfill_audit"', "wine_id"), JSON.stringify(answer)).toThrow(/REFUSING/);
    }
  });

  it("reads the foreign keys into the table and refuses any it could not keep intact", () => {
    expect(buildLegacyReferencesSql('public."xwines_catalog"')).toContain(`con.contype = 'f' AND con.confrelid = 'public."xwines_catalog"'::regclass`);
    const t = 'public."xwines_catalog"';
    expect(parseLegacyReferences(["fk|public|xwines_vintages|wine_id|wine_id", "fk|public|canonical_wines|xwines_wine_id|wine_id", "fks|2"], t, "wine_id"))
      .toEqual([
        { table: '"public"."canonical_wines"', column: "xwines_wine_id" },
        { table: '"public"."xwines_vintages"', column: "wine_id" },
      ]);
    expect(parseLegacyReferences(["fks|0"], t, "wine_id")).toEqual([]);
    expect(() => parseLegacyReferences([], t, "wine_id")).toThrow(/incomplete/);
    expect(() => parseLegacyReferences(["fks|1"], t, "wine_id")).toThrow(/incomplete/);
    expect(() => parseLegacyReferences(["fk|public|a|b|wine_id", "fks|1", "x"], t, "wine_id")).toThrow(/incomplete/);
    expect(() => parseLegacyReferences(["fk|public|a|b|name", "fks|1"], t, "wine_id")).toThrow(/not the cleanup key/);
    expect(() => parseLegacyReferences(["fk|public|a|b,c|wine_id,name", "fks|1"], t, "wine_id")).toThrow(/not the cleanup key/);
    expect(() => parseLegacyReferences(["fk|Public|a|b|wine_id", "fks|1"], t, "wine_id")).toThrow(/does not quote/);
  });
});

describe("openLegacyLive outside a verified run", () => {
  it("refuses before the fixture is created when no live environment is handed over", async () => {
    const create = vi.fn();
    await expect(openLegacyLive(create, { env: {} })).rejects.toThrow(/REFUSING/);
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses a hosted target handed over without the runner's marker, before the fixture is created", async () => {
    const create = vi.fn();
    const env = {
      RUN_PILOT_FRESH_LIVE_TESTS: "1",
      FRESH_CANDIDATE_API_URL: "https://example.invalid",
      FRESH_CANDIDATE_DB_URL: "postgresql://postgres:postgres@db.example.invalid:5432/postgres",
      FRESH_CANDIDATE_DB_OWNER_ROLE: "postgres",
      FRESH_CANDIDATE_DB_NAME: "postgres",
    };
    await expect(openLegacyLive(create, { env })).rejects.toThrow(/REFUSING/);
    expect(create).not.toHaveBeenCalled();
  });
});
