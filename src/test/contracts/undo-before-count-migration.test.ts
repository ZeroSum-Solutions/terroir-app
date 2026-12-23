import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0187. They read SQL text; the pgTAP suite proves behaviour on a database. */
const root = join(process.cwd(), "supabase");
const sql = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const NAME = "0187_undo_before_count";

/** From the argument list to the end of the body, so a rename or a schema change does not matter. */
function definition(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`), open = text.indexOf("$$", start), close = text.indexOf("$$;", open + 2);
  if (start < 0 || open < 0 || close < 0) throw new Error(`function not found: ${name}`);
  return text.slice(start + `function ${name}`.length, close);
}

/** 0162 moved the 0155 function behind a transport wrapper without changing its body. */
describe("migration 0187 against 0155", () => {
  const inner = "stock_internal.pilot_commit_physical_service_0155_transport";
  const before = definition(sql("migrations", "0155_physical_service_commands.sql"), "public.pilot_commit_physical_service");
  it("only adds the later-count guard, after the replay answer and the row locks", () => {
    const after = definition(sql("migrations", `${NAME}.sql`), inner);
    const start = after.indexOf(" -- 0187:"), end = after.indexOf(" old_event:=original.id;");
    expect(start).toBeGreaterThan(after.indexOf("for update of e;"));
    expect(start).toBeGreaterThan(after.indexOf("if result_value is not null then return result_value; end if;"));
    const guard = after.slice(start, end);
    for (const text of ["counted.event_kind='count'", "'stateVersion'", "p_venue_id is not null and ap.venue_id=p_venue_id", "ap.undo_state='undone'", "PHYSICAL_REVERSAL_INVALID"]) expect(guard).toContain(text);
    expect(after.replace(guard, "")).toBe(before);
  });
  it("puts the 0155 function back in the down file", () => {
    expect(definition(sql("migrations", "down", `${NAME}.down.sql`), inner)).toBe(before);
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
