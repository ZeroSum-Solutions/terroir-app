import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PHYSICAL_ERRORS } from "@/adapters/pilot/physical-ledger";
import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0191. They read SQL text; the pgTAP suite proves behaviour on a database. */
const root = join(process.cwd(), "supabase");
const sql = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const NAME = "0191_count_moved_stock";
const up = sql("migrations", `${NAME}.sql`), down = sql("migrations", "down", `${NAME}.down.sql`);
const INNER = "stock_internal.pilot_commit_count_before_moved_stock";

describe("migration 0191", () => {
  it("checks only a session that is not yet recorded, so a replayed key is answered as before, and checks before the count it wraps", () => {
    const replay = up.indexOf("not exists(select 1 from public.pilot_count_reconciliations where session_id=ses.id)"), moved = up.indexOf("PHYSICAL_COUNT_STOCK_MOVED"), newer = up.indexOf("PHYSICAL_COUNT_SUPERSEDED");
    const call = up.indexOf(`return ${INNER}(p_tenant_id,p_venue_id,p_operation_key,p_command);`);
    expect(replay).toBeGreaterThan(0);
    expect(moved).toBeGreaterThan(replay); expect(newer).toBeGreaterThan(replay);
    expect(call).toBeGreaterThan(Math.max(moved, newer));
  });
  it("takes the venue lock before it reads, so no delivery is recorded between the check and the count", () => {
    const lock = up.indexOf("stock_internal.lock_exact_count_scope("), read = up.indexOf("from public.pilot_count_sessions");
    expect(lock).toBeGreaterThan(0); expect(lock).toBeLessThan(read);
    expect(up).not.toMatch(/for (no key )?update/);
  });
  it("keeps rights as they were: one public command for signed-in people and a private inner one", () => {
    expect(up).toContain(`revoke all on function ${INNER}(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;`);
    expect(up).toContain("grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(down).toContain("grant execute on function public.pilot_commit_count(uuid,uuid,uuid,jsonb) to authenticated;");
    expect(down).toContain("drop function public.pilot_commit_count(uuid,uuid,uuid,jsonb);");
    expect(down).toContain(`alter function ${INNER}(uuid,uuid,uuid,jsonb) set schema public;`);
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("uses codes the app turns into a plain reason, as refusals the count can be sent again after", () => {
    for (const code of ["PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED"]) {
      expect(up).toContain(`errcode='PT409',message='${code}'`);
      expect(PHYSICAL_ERRORS).toContain(code);
    }
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
