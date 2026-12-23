import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0189. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const NAME = "0189_count_reversed_delivery";

/** From the argument list to the end of the body. */
function definition(text: string): string {
  const start = text.indexOf("function public.pilot_commit_count(p_tenant_id"), open = text.indexOf("$$", start), close = text.indexOf("$$;", open + 2);
  if (start < 0 || open < 0 || close < 0) throw new Error("function not found");
  return text.slice(start, close);
}

describe("migration 0189", () => {
  const up = sql("migrations", `${NAME}.sql`), down = sql("migrations", "down", `${NAME}.down.sql`);
  const before = definition(sql("migrations", "0168_exact_count_slices.sql"));

  it("adds one check to the 0168 count command, after its locks", () => {
    const after = definition(up), start = after.indexOf(" -- 0189:"), end = after.indexOf(" return stock_internal.pilot_commit_count_before_exact_slices(");
    expect(start).toBeGreaterThan(after.indexOf("stock_internal.lock_exact_count_scope("));
    const guard = after.slice(start, end);
    expect(guard).toContain("errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED'");
    expect(after.replace(guard, "")).toBe(before);
  });
  it("puts the 0168 body back in the down file, and neither file touches rights", () => {
    expect(definition(down)).toBe(before);
    for (const text of [up, down]) {
      expect(text).not.toMatch(/^(grant|revoke|drop|alter) /m);
      expect(text.match(/^create .*function /gm)).toEqual(["create or replace function "]);
    }
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
