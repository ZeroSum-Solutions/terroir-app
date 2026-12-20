// @vitest-environment node
//
// The legacy live helper's pure parts: identifier and value checks, the SQL text it
// sends, the leftover check, and its refusal to start without the verified local
// target. No database.
import { describe, expect, it, vi } from "vitest";

import { openLegacyLive } from "./legacy-live";
import {
  LEGACY_LEFTOVER_MARKER,
  assertNoLegacyLeftovers,
  buildLegacyDeleteSql,
  buildLegacyInsertSql,
  buildLegacyLeftoverSql,
  buildLegacyTwinCountSql,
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
});

describe("the SQL the helper sends", () => {
  it("replaces only exact twins, then inserts, in one body", () => {
    const sql = buildLegacyInsertSql("xwines_catalog", "wine_id", rows);
    expect(sql).toBe(`DELETE FROM public."xwines_catalog" WHERE ("wine_id" IS NOT DISTINCT FROM 7 AND "name" IS NOT DISTINCT FROM 'Synthetic O''Cuvee' AND "country" IS NOT DISTINCT FROM NULL)
   OR ("wine_id" IS NOT DISTINCT FROM 8 AND "name" IS NOT DISTINCT FROM 'Synthetic Cuvee' AND "country" IS NOT DISTINCT FROM 'Testland');
INSERT INTO public."xwines_catalog" ("wine_id", "name", "country") VALUES
  (7, 'Synthetic O''Cuvee', NULL),
  (8, 'Synthetic Cuvee', 'Testland');`);
    expect(sql).not.toMatch(/\b(BEGIN|COMMIT)\b/);
    expect(buildLegacyTwinCountSql("xwines_catalog", "wine_id", rows)).toBe(`SELECT count(*) FROM public."xwines_catalog" WHERE ("wine_id" IS NOT DISTINCT FROM 7 AND "name" IS NOT DISTINCT FROM 'Synthetic O''Cuvee' AND "country" IS NOT DISTINCT FROM NULL)
   OR ("wine_id" IS NOT DISTINCT FROM 8 AND "name" IS NOT DISTINCT FROM 'Synthetic Cuvee' AND "country" IS NOT DISTINCT FROM 'Testland')`);
  });

  const tracked: LegacyTracked[] = [
    { table: "wines", key: "id", keys: ["w-1"] },
    { table: "producer_backfill_audit", key: "wine_id", keys: ["w-1", "w-2"] },
  ];

  it("deletes the latest insert first, by tracked key only", () => {
    expect(buildLegacyDeleteSql(tracked)).toBe([
      `DELETE FROM public."producer_backfill_audit" WHERE "wine_id" IN ('w-1', 'w-2');`,
      `DELETE FROM public."wines" WHERE "id" IN ('w-1');`,
    ].join("\n"));
    expect(buildLegacyDeleteSql([])).toBe("");
  });

  it("recounts every tracked insert from the tracked list, one line each", () => {
    expect(buildLegacyLeftoverSql(tracked)).toBe([
      `SELECT 'public."wines"' || '|' || count(*) FROM public."wines" WHERE "id" IN ('w-1')`,
      "UNION ALL",
      `SELECT 'public."producer_backfill_audit"' || '|' || count(*) FROM public."producer_backfill_audit" WHERE "wine_id" IN ('w-1', 'w-2')`,
    ].join("\n"));
  });

  it("passes only when every tracked count is zero", () => {
    expect(() => assertNoLegacyLeftovers(['public."wines"|0', 'public."producer_backfill_audit"|0'], tracked)).not.toThrow();
    expect(() => assertNoLegacyLeftovers(['public."wines"|0', 'public."producer_backfill_audit"|2'], tracked))
      .toThrow(new RegExp(`${LEGACY_LEFTOVER_MARKER}: tracked rows remain after cleanup: public."producer_backfill_audit"\\|2`));
    expect(() => assertNoLegacyLeftovers(['public."wines"|10'], tracked.slice(0, 1))).toThrow(LEGACY_LEFTOVER_MARKER);
    // A missing line is a failure, never a pass.
    expect(() => assertNoLegacyLeftovers(['public."wines"|0'], tracked)).toThrow(/expected 2 count line/);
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
