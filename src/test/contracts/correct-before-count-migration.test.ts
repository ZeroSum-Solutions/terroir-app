import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0188. They read SQL text; the pgTAP suite proves behaviour on a database. */
const root = join(process.cwd(), "supabase");
const sql = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const NAME = "0188_correct_before_count";
const RECEIPT = "stock_internal.pilot_commit_receipt_v1", WRAPPER = "stock_internal.pilot_commit_receipt_before_cost_recovery";
const SERVICE = "stock_internal.pilot_commit_physical_service_0155_transport", ASSISTANT = "agent_internal.receipt_counted";

/** From the argument list to the end of the body, so a rename or a schema change does not matter. */
function definition(text: string, name: string): string {
  const found = /create (?:or replace )?function /g, starts = [...text.matchAll(found)].map(match => match.index + match[0].length);
  const start = starts.find(at => text.startsWith(`${name}(`, at)) ?? -1, open = text.indexOf("$$", start), close = text.indexOf("$$;", open + 2);
  if (start < 0 || open < 0 || close < 0) throw new Error(`function not found: ${name}`);
  return text.slice(start + name.length, close);
}
/** The text with one exact passage replaced; fails when the passage is missing or repeated. */
function swap(text: string, from: string, to: string): string {
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, () => to);
}

describe("migration 0188", () => {
  const up = sql("migrations", `${NAME}.sql`), down = sql("migrations", "down", `${NAME}.down.sql`);
  /** 0155 renamed the 0153 function without changing its body, and 0164 renamed the 0155 wrapper. */
  const receipt = definition(sql("migrations", "0153_stock_ledger.sql"), "public.pilot_commit_receipt");
  const wrapper = definition(sql("migrations", "0155_physical_service_commands.sql"), "public.pilot_commit_receipt");
  const service = definition(sql("migrations", "0187_undo_before_count.sql"), SERVICE);

  it("changes the receipt command in three places only: the time, the count check and the bottle work", () => {
    const after = definition(up, RECEIPT);
    const checkStart = after.indexOf("  -- 0188: every lock"), check = after.slice(checkStart, after.indexOf("  ids:=array_remove("));
    const workStart = after.indexOf("  -- 0188: from the 0155 wrapper"), work = after.slice(workStart, after.lastIndexOf("  return result_value;"));
    // After the repeated key's answer, and after the last lock.
    expect(checkStart).toBeGreaterThan(after.indexOf("return old_op.result;"));
    expect(checkStart).toBeGreaterThan(after.lastIndexOf("for update"));
    expect(check.replace(/--.*\n/, "").replace(/\s+/g, " ").trim()).toBe("at_time:=clock_timestamp(); "
      + "if command_kind<>'receive' and stock_internal.receipt_counted(p_business_id,target_receipt) then "
      + "raise exception using errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE'; end if;");
    // The wrapper's own statements, reading the receipt id the command already checked.
    const statements = wrapper.slice(wrapper.indexOf(" if exists(select 1 from public.physical_bottles"), wrapper.lastIndexOf(" end if; return r;"));
    expect(work.split("\n").slice(1).join("\n")).toBe(`  if command_kind<>'receive' then\n${statements.replaceAll("(p_command->>'receipt_id')::uuid", "target_receipt")}  end if;\n`);
    expect(swap(swap(swap(after, check, ""), work, ""), "at_time timestamptz;", "at_time timestamptz:=clock_timestamp();")).toBe(receipt);
  });
  it("leaves the wrapper nothing to do after the command answered", () => {
    expect(definition(up, WRAPPER).split("$$")[1].replace(/\s+/g, " ").trim())
      .toBe("begin return stock_internal.pilot_commit_receipt_v1(p_business_id,p_venue_id,p_operation_key,p_command); end");
  });
  it("only swaps the service command's own copy of the standing-count rule for the shared one", () => {
    const copy = "\n and not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=p_tenant_id and p_venue_id is not null and ap.venue_id=p_venue_id"
      + "\n and ap.kind='count.commit' and ap.undo_state='undone' and co.operation_key in (ap.operation_key,ap.undo_operation_key))) then";
    expect(definition(up, SERVICE)).toBe(swap(swap(service, " join public.stock_operations co on co.id=counted.operation_id", ""), copy,
      "\n and stock_internal.count_stands(counted.operation_id)) then"));
    expect(definition(up, "stock_internal.count_stands").replace(/\s+/g, " ")).toContain("ap.owner_tenant_id=co.owner_tenant_id and ap.venue_id=co.venue_id "
      + "and ap.kind='count.commit' and ap.undo_state='undone' and co.operation_key in (ap.operation_key,ap.undo_operation_key)");
  });
  it("puts all four functions back in the down file and drops the two it added", () => {
    expect(definition(down, RECEIPT)).toBe(receipt);
    expect(definition(down, WRAPPER)).toBe(wrapper);
    expect(definition(down, SERVICE)).toBe(service);
    expect(definition(down, ASSISTANT)).toBe(definition(sql("migrations", "0172_agent_count_proposals.sql"), ASSISTANT));
    expect(down.match(/^[ \t]*create or replace function /gim)).toHaveLength(4);
    for (const name of ["stock_internal.receipt_counted(uuid,uuid)", "stock_internal.count_stands(uuid)"]) expect(down).toContain(`drop function ${name};`);
  });
  it("lets nobody call the shared checks directly", () => {
    expect(up).toContain("revoke all on function stock_internal.count_stands(uuid),stock_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;");
    expect(up.replace(/--.*$/gm, "")).not.toMatch(/\bgrant\b/i);
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
