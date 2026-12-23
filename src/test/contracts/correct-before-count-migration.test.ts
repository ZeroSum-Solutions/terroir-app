import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0188. They read SQL text; the pgTAP suite proves behaviour on a database. */
const root = join(process.cwd(), "supabase");
const sql = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const NAME = "0188_correct_before_count";
const RECEIPT = "stock_internal.pilot_commit_receipt_v1", SERVICE = "stock_internal.pilot_commit_physical_service_0155_transport", ASSISTANT = "agent_internal.receipt_counted";

/** From the argument list to the end of the body, so a rename or a schema change does not matter. */
function definition(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(`), open = text.indexOf("$$", start), close = text.indexOf("$$;", open + 2);
  if (start < 0 || open < 0 || close < 0) throw new Error(`function not found: ${name}`);
  return text.slice(start + `function ${name}`.length, close);
}

describe("migration 0188", () => {
  const up = sql("migrations", `${NAME}.sql`), down = sql("migrations", "down", `${NAME}.down.sql`);
  /** 0155 renamed the 0153 function without changing its body. */
  const receipt = definition(sql("migrations", "0153_stock_ledger.sql"), "public.pilot_commit_receipt");
  const service = definition(sql("migrations", "0187_undo_before_count.sql"), SERVICE);

  it("only adds the count guard to the receipt command, after the replay answer and the row locks", () => {
    const after = definition(up, RECEIPT), start = after.indexOf("  -- 0188:"), end = after.indexOf("  ids:=array_remove(");
    expect(start).toBeGreaterThan(after.indexOf("return old_op.result;"));
    expect(start).toBeGreaterThan(after.indexOf("order by b.account_id,b.lot_id for update;"));
    const guard = after.slice(start, end);
    for (const text of ["stock_internal.receipt_counted(p_business_id,target_receipt)", "errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE'"]) expect(guard).toContain(text);
    expect(after.replace(guard, "")).toBe(receipt);
  });
  it("only swaps the service command's own copy of the standing-count rule for the shared one", () => {
    const after = definition(up, SERVICE), shared = "\n and stock_internal.count_stands(counted.operation_id)) then";
    const [before, rest] = after.split(shared);
    expect(rest).toBeDefined();
    expect(service.replace(" join public.stock_operations co on co.id=counted.operation_id", "").startsWith(before)).toBe(true);
    expect(service.endsWith(rest)).toBe(true);
    const rule = "ap.kind='count.commit' and ap.undo_state='undone' and co.operation_key in (ap.operation_key,ap.undo_operation_key)";
    expect(service.replace(/\s+/g, " ")).toContain(rule);
    expect(definition(up, "stock_internal.count_stands").replace(/\s+/g, " ")).toContain(rule);
  });
  it("puts all three functions back in the down file and drops the two it added", () => {
    expect(definition(down, RECEIPT)).toBe(receipt);
    expect(definition(down, SERVICE)).toBe(service);
    expect(definition(down, ASSISTANT)).toBe(definition(sql("migrations", "0172_agent_count_proposals.sql"), ASSISTANT));
    for (const name of ["stock_internal.receipt_counted(uuid,uuid)", "stock_internal.count_stands(uuid)"]) expect(down).toContain(`drop function ${name};`);
  });
  it("lets nobody call the shared checks directly", () => {
    expect(up).toContain("revoke all on function stock_internal.count_stands(uuid),stock_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;");
    expect(up).not.toMatch(/^grant /m);
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
