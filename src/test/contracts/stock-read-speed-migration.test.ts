import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Source checks on migration 0186. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", "migrations", ...path), "utf8");
const up = sql("0186_stock_read_speed.sql"), down = sql("down", "0186_stock_read_speed.down.sql"), before = sql("0174_agent_stock_summary.sql");
/** The summary function with its grants and comment, from its create line to the end of the file. */
const summary = (text: string) => text.slice(text.search(/create (or replace )?function public\.pilot_stock_summary/)).replace("create or replace function", "create function");

describe("migration 0186", () => {
  it("puts 0174's stock summary back word for word", () => {
    expect(summary(down)).toBe(summary(before));
  });
  it("changes the summary only where it finds a lot's receipt", () => {
    const was = summary(before).split("\n"), is = summary(up).split("\n");
    expect(was.filter((line) => !is.includes(line)).map((line) => line.trim())).toEqual([
      "-- Once per lot, not once per row: each lookup is by primary key.",
      "rl.package_volume_ml as line_volume_ml,rl.identity_snapshot",
      "join public.receipts r on r.id=li.receipt_id and r.owner_tenant_id=li.line_owner and r.venue_id=li.line_venue",
      "and r.owner_tenant_id=p_business_id and r.venue_id=p_venue_id",
      "'Agent stock summary (0174): under the caller''s row security, the venue''s sealed balances at active places, its '",
    ]);
  });
  it("counts and shows bottles under the same rule", () => {
    const rules = up.match(/\(r\.venue_id=any[\s\S]*?c\.venue_id is null and v_personal\)\)/g)!.map((rule) => rule.replace(/\s+/g, " "));
    expect(rules).toHaveLength(2);
    expect(rules[0]).toBe(rules[1]);
  });
});
