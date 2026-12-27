import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PHYSICAL_ERRORS } from "@/adapters/pilot/physical-ledger";
import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0194. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0194_count_reversed_delivery";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.startsWith("--")).join("\n");
const INNER = "stock_internal.pilot_commit_count_before_reversed_delivery";
const commit = code.slice(code.indexOf("create function public.pilot_commit_count"));
const runbook = read("docs", "runbooks", "rebuild-release.md");
const section = runbook.slice(runbook.indexOf("### Migration 0194"), runbook.indexOf("## Release approval checklist"));

describe("migration 0194", () => {
  it("runs the count it wraps first and checks only a count that was not a replay", () => {
    const call = commit.indexOf(`:=${INNER}(p_tenant_id,p_venue_id,p_operation_key,p_command)`);
    const replay = commit.indexOf("result_value->'replayed'='false'::jsonb");
    expect(call).toBeGreaterThan(0);
    expect(replay).toBeGreaterThan(call);
    expect(commit.indexOf("PHYSICAL_COUNT_DELIVERY_REVERSED")).toBeGreaterThan(replay);
  });
  it("wraps the 0191 command and replaces nothing", () => {
    expect(code).toContain("alter function public.pilot_commit_count(uuid,uuid,uuid,jsonb) set schema stock_internal;");
    expect(code).toContain("rename to pilot_commit_count_before_reversed_delivery;");
    expect(code).not.toContain("create or replace");
    expect(code).not.toMatch(/create function public\.pilot_(begin_count|commit_receipt)/);
  });
  it("looks only at postings that add bottles outside the outside account, from this count's own operation", () => {
    expect(commit).toContain("p.quantity_delta>0");
    expect(commit).toContain("a.kind<>'external_receipt'");
    expect(commit).toContain("so.operation_key=p_operation_key");
    expect(commit).toContain("m.kind='count'");
    expect(code).toContain("r.reverses_movement_id=m.id");
  });
  it("keeps the settings and rights: one public command for signed-in people, private inner ones", () => {
    expect(commit).toContain("language plpgsql volatile security definer set search_path='' as $$");
    expect(code).toContain(`revoke all on function ${INNER}(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;`);
    expect(code).toContain("revoke all on function stock_internal.lot_delivery_reversed(uuid) from public,anon,authenticated,service_role;");
    expect(code).toContain("grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(down).toContain("grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(down).toContain("drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);");
    expect(down).toContain("drop function stock_internal.lot_delivery_reversed(uuid);");
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("uses a code the app turns into a plain reason", () => {
    expect(up).toContain("errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED'");
    expect(PHYSICAL_ERRORS).toContain("PHYSICAL_COUNT_DELIVERY_REVERSED");
  });
  it("is covered by the forward suite and a rollback pair", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
  it("tells the runbook reader to ship the new app first and to run the down file before an older app goes back", () => {
    expect(section).toMatch(/new app goes out before 0194/i);
    expect(section).toMatch(/down file before an older app/i);
    expect(section).toMatch(/reload/i);
  });
});
