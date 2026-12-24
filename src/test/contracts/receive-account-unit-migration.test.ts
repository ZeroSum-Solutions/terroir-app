import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0192. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0192_receive_account_unit";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const original = read("supabase", "migrations", "0153_stock_ledger.sql");
const LOOKUP = "select a.id into boundary_id from public.stock_accounts a where a.owner_tenant_id=p_business_id and a.kind='external_receipt'";
const body = (text: string) => text.slice(text.indexOf("create or replace function"), text.lastIndexOf("end $$;"));
const lines = (text: string) => text.split("\n");

describe("migration 0192", () => {
  it("is the receiving command of 0153 with the unit added to one lookup and nothing else", () => {
    const start = original.indexOf("create function public.pilot_commit_receipt");
    const first = original.slice(start, original.indexOf("end $$;", start));
    const a = lines(first.replace("create function public.pilot_commit_receipt", "create or replace function stock_internal.pilot_commit_receipt_v1"));
    const b = lines(body(up));
    expect(b).toHaveLength(a.length);
    const changed = a.map((line, i) => [line, b[i]] as const).filter(([x, y]) => x !== y);
    expect(changed).toHaveLength(1);
    expect(changed[0][0]).toContain(`${LOOKUP} and a.active;`);
    expect(changed[0][1]).toContain(`${LOOKUP} and a.unit_kind='package' and a.active;`);
  });
  it("keeps the signature, security definer and the empty search path, and leaves rights alone", () => {
    expect(up).toContain("create or replace function stock_internal.pilot_commit_receipt_v1(p_business_id uuid,p_venue_id uuid,p_operation_key uuid,p_command jsonb)");
    expect(up).toContain("returns jsonb language plpgsql security definer set search_path='' as $$");
    expect(up).not.toMatch(/\b(grant|revoke)\b/);
    expect(up).not.toMatch(/create function public\./);
  });
  it("is undone by the 0153 text of the same function", () => {
    expect(down).toContain(`${LOOKUP} and a.active;`);
    expect(down).not.toContain("a.unit_kind='package' and a.active");
    expect(down).toContain("create or replace function stock_internal.pilot_commit_receipt_v1(");
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("is covered by the forward suite and a rollback pair", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
