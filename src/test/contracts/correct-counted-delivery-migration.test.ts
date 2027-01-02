import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0197. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0197_correct_counted_delivery";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.trimStart().startsWith("--")).join("\n");
const body = (sql: string, start: string) => { const from = sql.indexOf(start); return from < 0 ? "" : sql.slice(from, sql.indexOf("end $$;", from) + "end $$;".length); };
const kinds = (sql: string) => [...(/stock_operations_kind_check check\(kind in\s*\(([^)]*)\)/.exec(sql)?.[1] ?? "").matchAll(/'([^']+)'/g)].map(match => match[1]);
const command = body(code, "create or replace function public.pilot_commit_receipt");
const runbook = read("docs", "runbooks", "rebuild-release.md");
const section = runbook.slice(runbook.indexOf("### Migration 0197"), runbook.indexOf("## Release approval checklist"));

describe("migration 0197", () => {
  it("only adds to the log: nothing in it updates or deletes a stored row, or touches the guards that forbid it", () => {
    expect(code).not.toMatch(/\b(?:delete\s+from|truncate|update\s+(?:public|stock_internal|agent_internal)\.)/i);
    expect(code).not.toMatch(/(?:drop|disable|alter)\s+trigger/i);
  });
  it("keeps every earlier operation kind, adds two, and the down file puts the old list back", () => {
    const before = kinds(read("supabase", "migrations", "0178_batch_setup_and_move.sql"));
    expect(before.length).toBeGreaterThan(20);
    expect(kinds(up)).toEqual([...before, "count_set_aside", "count_carry"]);
    expect(kinds(down)).toEqual(before);
  });
  it("takes the locks in 0193's order before it looks at the key, and looks at the count only after that", () => {
    const steps = ["stock_internal.lock_receiving_authority(p_business_id,p_venue_id)", "from public.tenants t join public.businesses b on b.id=t.id",
      "from public.venues v where v.id=p_venue_id", "so.operation_key=p_operation_key", "stock_internal.receipt_counted(p_business_id,target)", "g,'count_set_aside',p_operation_key",
      "result_value:=stock_internal.pilot_commit_receipt_before_counted_delivery", "'STOCK_REVERSAL_UNAVAILABLE'", "g,'count_carry',p_operation_key"].map(text => command.indexOf(text));
    expect(steps[0]).toBeGreaterThan(0);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });
  it("lets a count stand by the balance's version, never by a time or an earlier sum", () => {
    expect(command).toContain("(e.after_state->>'postingVersion')::bigint=b.posting_version");
    expect(command).not.toMatch(/committed_at|occurred_at|recorded_at|cutoff|pilot_count_lot_snapshots/);
  });
  it("keeps one command and one read for signed-in people, and every helper private", () => {
    expect([...code.matchAll(/^grant execute on function (\S+?)\(/gm)].map(match => match[1])).toEqual(["public.pilot_commit_receipt", "public.pilot_receipt_corrections"]);
    const revoked = [...code.matchAll(/^revoke all on function ([\s\S]*?) from public,anon,authenticated,service_role;/gm)].map(match => match[1]).join(",");
    for (const [, name] of code.matchAll(/create (?:or replace )?function (\S+?)\(/g)) expect(revoked, name).toContain(`${name}(`);
  });
  it("goes down to 0193's command word for word, and only while no counted delivery was corrected", () => {
    const start = "function public.pilot_commit_receipt(p_business_id";
    expect(body(down, start)).toBe(body(read("supabase", "migrations", "0193_correct_before_count.sql"), start));
    expect(down).toContain("if exists(select 1 from public.stock_operations where kind in ('count_set_aside','count_carry')) then");
    expect(down.indexOf("COUNT_CORRECTIONS_RECORDED")).toBeGreaterThan(0);
    expect(down.indexOf("COUNT_CORRECTIONS_RECORDED")).toBeLessThan(down.indexOf("drop function"));
  });
  it("is covered by the forward suite and a rollback pair, and goes down before the migrations it builds on", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    const file = `supabase/migrations/down/${NAME}.down.sql`;
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual(expect.objectContaining({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: file }));
    // A later migration that replaces the same stock functions goes down before this one, and so does one that replaces the bottle lines of those. So these
    // end with the same list.
    const later = ROLLBACK_ROUNDTRIP_MIGRATIONS.find(pair => pair.name === NAME)?.unwind ?? [];
    for (const down of later) expect(read(...down.split("/"))).toMatch(/function (stock_internal\.check_operation|member_internal\.bottle_lines)\(/);
    for (const version of ["0175", "0176", "0178", "0193"]) expect(ROLLBACK_ROUNDTRIP_MIGRATIONS.find(pair => pair.name.startsWith(version))).toMatchObject({ unwind: [...later, file] });
  });
  it("tells the runbook reader the order, and that it can't be taken back once used", () => {
    expect(section).toMatch(/Take 0197 back before 0195, 0194, 0193/);
    expect(section).toContain("COUNT_CORRECTIONS_RECORDED");
    expect(section).toMatch(/can’t load|can't load/);
  });
});
