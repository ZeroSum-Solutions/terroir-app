import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0193. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0193_correct_before_count";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.startsWith("--")).join("\n");
const INNER = "stock_internal.pilot_commit_receipt_before_counted_delivery";
const commandStart = code.indexOf("create function public.pilot_commit_receipt");
const command = code.slice(commandStart, code.indexOf("end $$;", commandStart) + "end $$;".length);
const runbook = read("docs", "runbooks", "rebuild-release.md");
const section = runbook.slice(runbook.indexOf("### Migration 0193"), runbook.indexOf("## Release approval checklist"));

describe("migration 0193", () => {
  it("takes the command's locks before it reads whether the key was used, so a retry of a running correction waits for the first call", () => {
    const grants = command.indexOf("stock_internal.lock_receiving_authority(p_business_id,p_venue_id)");
    const tenant = command.indexOf("from public.tenants t join public.businesses b on b.id=t.id");
    const venue = command.indexOf("from public.venues v where v.id=p_venue_id");
    const known = command.indexOf("known:=exists(");
    expect(grants).toBeGreaterThan(0);
    expect(tenant).toBeGreaterThan(grants);
    expect(venue).toBeGreaterThan(tenant);
    expect(known).toBeGreaterThan(venue);
    expect(command.slice(0, known)).toContain("if p_command->>'kind' in ('reverse','replace') then");
    // A person without the right to correct here must not hold another business's rows while the command refuses.
    const right = command.indexOf("sg.revoked_at is null and sg.can_correct and");
    expect(right).toBeGreaterThan(grants);
    expect(tenant).toBeGreaterThan(right);
    // The same order as the command it wraps (0192): the person's grants, then the business, then the venue.
    const inner = read("supabase", "migrations", "0192_receive_account_unit.sql");
    expect(inner.indexOf("from public.scope_grants sg")).toBeLessThan(inner.indexOf("from public.tenants t join public.businesses b"));
    expect(inner.indexOf("from public.tenants t join public.businesses b")).toBeLessThan(inner.indexOf("from public.venues v where v.id=p_venue_id"));
  });
  it("runs the correction it wraps first and refuses only a new reverse or replace", () => {
    const call = command.indexOf(`:=${INNER}(p_business_id,p_venue_id,p_operation_key,p_command)`);
    const known = command.indexOf("known:=exists(");
    const refusal = command.indexOf("STOCK_REVERSAL_UNAVAILABLE");
    expect(known).toBeGreaterThan(0);
    expect(call).toBeGreaterThan(known);
    expect(refusal).toBeGreaterThan(call);
    expect(command).toContain("if not known and p_command->>'kind' in ('reverse','replace')");
  });
  it("wraps the old command and the assistant's check instead of replacing them", () => {
    expect(code).toContain("alter function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) set schema stock_internal;");
    expect(code).toContain("rename to pilot_commit_receipt_before_counted_delivery;");
    expect(code).toContain("alter function agent_internal.receipt_counted(uuid,uuid) rename to receipt_counted_before_person_count;");
    expect(code).not.toContain("create or replace");
    expect(code).toContain("agent_internal.receipt_counted_before_person_count(t,receipt) or stock_internal.receipt_counted(t,receipt)");
  });
  it("lets an undone assistant count and the count that undid it stand aside, as 0187 and 0191 do", () => {
    expect(code).toContain("ap.kind='count.commit' and ap.undo_state='undone'");
    expect(code).toContain("so.operation_key in (ap.operation_key,ap.undo_operation_key)");
  });
  it("keeps the settings and rights: one public command for signed-in people, private inner ones", () => {
    expect(command).toContain("language plpgsql volatile security definer set search_path='' as $$");
    expect(code).toContain(`revoke all on function ${INNER}(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;`);
    expect(code).toContain("grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(code).toContain("revoke all on function stock_internal.count_stands(uuid),stock_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;");
    expect(code).toContain("revoke all on function agent_internal.receipt_counted_before_person_count(uuid,uuid),agent_internal.receipt_counted(uuid,uuid) from public,anon,authenticated,service_role;");
    expect(down).toContain("grant execute on function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(down).toContain("drop function public.pilot_commit_receipt(uuid,uuid,uuid,jsonb);");
    expect(down).toContain("rename to receipt_counted;");
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("uses the refusal code the screens already show, and adds no table", () => {
    expect(code).toContain("errcode='22023',message='STOCK_REVERSAL_UNAVAILABLE'");
    expect(code).not.toMatch(/create table/);
  });
  it("is covered by the forward suite and a rollback pair", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql`,
      unwind: expect.arrayContaining(["supabase/migrations/down/0197_correct_counted_delivery.down.sql"]) });
  });
  it("tells the runbook reader that 0197 lifts its refusal, and names the known limit", () => {
    expect(section).toMatch(/0197 replaces this refusal/i);
    expect(section).toMatch(/replaced before 0193/i);
  });
});
