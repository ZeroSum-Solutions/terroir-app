import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { PHYSICAL_ERRORS } from "@/adapters/pilot/physical-ledger";
import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0191. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0191_count_moved_stock";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.startsWith("--")).join("\n");
const INNER = "stock_internal.pilot_commit_count_before_moved_stock";
const commit = code.slice(code.indexOf("create function public.pilot_commit_count"));
const runbook = read("docs", "runbooks", "rebuild-release.md");
const section = runbook.slice(runbook.indexOf("### Migration 0191"), runbook.indexOf("### Migration 0192"));

describe("migration 0191", () => {
  it("runs the count it wraps first, so a wrong account, an invalid command, a used key and a replay are answered as before", () => {
    const call = commit.indexOf(`:=${INNER}(p_tenant_id,p_venue_id,p_operation_key,p_command)`);
    const replay = commit.indexOf("result_value->'replayed'='false'::jsonb");
    expect(call).toBeGreaterThan(0);
    expect(replay).toBeGreaterThan(call);
    for (const refusal of ["PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_STOCK_MOVED"]) expect(commit.indexOf(refusal)).toBeGreaterThan(replay);
  });
  it("compares postings and counts kept when the session began, never a clock time", () => {
    expect(code).not.toMatch(/updated_at|cutoff|observed_at|clock_timestamp|now\(\)|statement_timestamp/);
    expect(code).toContain("b.posting_version");
    expect(code).toContain("stock_internal.count_outside(base.session_id) is distinct from base.outside");
  });
  it("keeps which counts stood at the start, not how many, and does so for every begin whatever its version", () => {
    expect(code).toContain("standing uuid[] not null");
    expect(code).toContain("if not (stock_internal.count_standing(base.session_id) <@ base.standing) then");
    expect(code).not.toMatch(/newer_counts|'version'/);
  });
  it("lets an undone assistant count and the count that undid it stand aside, as 0187 does", () => {
    expect(code).toContain("ap.kind='count.commit' and ap.undo_state='undone' and so.operation_key in (ap.operation_key,ap.undo_operation_key)");
  });
  it("keeps the baseline closed and fixed, and rights as they were: one public command for signed-in people and private inner ones", () => {
    expect(code).toContain("enable row level security");
    expect(code).toContain("revoke all on public.pilot_count_baselines from public,anon,authenticated,service_role;");
    expect(code).toContain("for each row execute function stock_internal.immutable_history()");
    expect(code).toContain(`revoke all on function ${INNER}(uuid,uuid,uuid,jsonb) from public,anon,authenticated,service_role;`);
    for (const name of ["pilot_commit_count", "pilot_begin_count"]) {
      expect(code).toContain(`grant execute on function public.${name}(uuid,uuid,uuid,jsonb) to authenticated;`);
      expect(down).toContain(`grant execute on function public.${name}(uuid,uuid,uuid,jsonb) to authenticated;`);
      expect(down).toContain(`drop function public.${name}(uuid,uuid,uuid,jsonb);`);
    }
    expect(down).toContain("drop table public.pilot_count_baselines;");
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("uses codes the app turns into a plain reason, and that close the count", () => {
    for (const code of ["PHYSICAL_COUNT_STOCK_MOVED", "PHYSICAL_COUNT_SUPERSEDED"]) {
      expect(up).toContain(`errcode='PT409',message='${code}'`);
      expect(PHYSICAL_ERRORS).toContain(code);
    }
  });
  it("checks the restored commands by a digest of the whole body 0168 gave them", () => {
    const source = read("supabase", "migrations", "0168_exact_count_slices.sql"), seed = read("supabase", "tests", "0191_roundtrip_seed.sql");
    for (const name of ["public.pilot_begin_count", "public.pilot_commit_count"]) {
      const open = source.indexOf("$$", source.indexOf(`create function ${name}(`)) + 2;
      expect(seed, name).toContain(createHash("md5").update(source.slice(open, source.indexOf("$$", open))).digest("hex"));
    }
  });
  it("is covered by the forward suite and a rollback pair that checks what is left and what comes back", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql`,
      unwind: ["supabase/migrations/down/0195_undo_after_other_place.down.sql", "supabase/migrations/down/0194_count_reversed_delivery.down.sql"],
      seed: "supabase/tests/0191_roundtrip_seed.sql", check: "supabase/tests/0191_roundtrip_check.sql" });
  });
  it("tells the runbook reader to ship the new app first, to run the down file before an older app goes back, and that open tabs need a reload", () => {
    expect(section).toMatch(/new app (goes )?(out )?before 0191|before 0191[^.]*new app/i);
    expect(section).toMatch(/down file before an older app/i);
    expect(section).toMatch(/reload/i);
    expect(section).not.toMatch(/until they discard the count/i);
    expect(section).toMatch(/one (new )?table/i);
    expect(section).not.toMatch(/changes no table/i);
  });
});
