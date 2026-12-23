import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Source checks on migration 0184. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const NAME = "0184_close_batch_stock_commands.sql", BATCH = "0178_batch_setup_and_move.sql";
const up = sql("migrations", NAME), down = sql("migrations", "down", NAME.replace(".sql", ".down.sql"));
const statements = (text: string) => text.replace(/^\s*--.*$/gm, "").split(";").map((part) => part.trim()).filter(Boolean);
const grants = (text: string) => statements(text).filter((statement) => /^grant execute\b/i.test(statement));
const RELOAD = "notify pgrst,'reload schema'";

describe("migration 0184", () => {
  const [granted, ...others] = grants(sql("migrations", BATCH));
  const signatures = granted.replace(/^grant execute on function /, "").replace(/ to authenticated$/, "");

  it("takes both batch commands, by exact signature, from every caller role and does nothing else", () => {
    expect(others).toEqual([]);
    expect(signatures).toBe("public.pilot_materialize_bottles_batch(uuid,uuid,uuid,jsonb),public.pilot_commit_batch_move(uuid,uuid,uuid,jsonb)");
    expect(statements(up)).toEqual([`revoke execute on function ${signatures} from public,anon,authenticated,service_role`, RELOAD]);
  });
  it("grants back exactly what 0178 granted in the down file", () => {
    expect(statements(down)).toEqual([granted, RELOAD]);
  });
  it("tells whoever reopens the commands to fix the late move in the same migration", () => {
    expect(up).toMatch(/TO REOPEN:[^;]*grant execute to authenticated again[^;]*must fix this first/);
  });
  it("opens the commands in the two suites with that same grant, before 0178's suite signs anyone in", () => {
    const suite = sql("tests", BATCH);
    expect(grants(sql("tests", NAME))).toEqual([granted]);
    expect(grants(suite)).toEqual([granted]);
    expect(suite.indexOf(`${granted};`)).toBeLessThan(suite.indexOf("set local role authenticated;"));
  });
});
