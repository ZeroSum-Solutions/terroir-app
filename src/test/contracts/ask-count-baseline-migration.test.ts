import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0196. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0196_ask_count_baseline";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.trimStart().startsWith("--")).join("\n");
const between = (from: string, to: string) => code.slice(code.indexOf(from), code.indexOf(to, code.indexOf(from)));
const facts = between("create function agent_internal.count_facts", "alter function");
const propose = between("create function agent_internal.count_propose", "alter function");
const confirm = between("create function agent_internal.count_confirm", "revoke all on function");
const squash = (text: string) => text.replace(/\s+/g, " ");

describe("migration 0196", () => {
  it("judges stock and standing counts by the same rules as 0191, never by a clock time", () => {
    expect(facts).not.toMatch(/updated_at|cutoff|observed_at|clock_timestamp|now\(\)|statement_timestamp/);
    const session = squash(read("supabase", "migrations", "0191_count_moved_stock.sql"));
    for (const rule of ["coalesce(jsonb_object_agg(b.lot_id::text||':'||b.account_id::text,b.posting_version),'{}'::jsonb)",
      "not exists(select 1 from public.agent_proposals ap where ap.owner_tenant_id=so.owner_tenant_id and so.venue_id is not null and ap.venue_id=so.venue_id and ap.kind='count.commit' and ap.undo_state='undone' and so.operation_key in (ap.operation_key,ap.undo_operation_key))"]) {
      expect(squash(facts)).toContain(rule);
      expect(session).toContain(rule);
    }
  });
  it("keeps the facts only for a proposal that is new, so sending it again can't make them younger", () => {
    expect(propose.indexOf("known:=found")).toBeLessThan(propose.indexOf("count_propose_before_baseline("));
    expect(propose).toMatch(/if not known then\s+insert into public\.agent_count_baselines/);
  });
  it("answers for the person and the proposal first, then compares, and begins no count when it is out of date", () => {
    const order = ["count_authorize(", "from public.agent_count_baselines", "PHYSICAL_COUNT_SUPERSEDED", "PHYSICAL_COUNT_STOCK_MOVED", "status='stale'", "event(p,'stale'", "count_confirm_before_baseline("].map(text => confirm.indexOf(text));
    expect(order.every(at => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
  it("keeps the table closed and fixed and every function private, before and after the down file", () => {
    expect(code).toContain("alter table public.agent_count_baselines enable row level security;");
    expect(code).toContain("revoke all on public.agent_count_baselines from public,anon,authenticated,service_role;");
    expect(code).toContain("for each row execute function agent_internal.immutable_event()");
    for (const text of [up, down]) { expect(text).not.toMatch(/^grant /m); expect(text).not.toContain("\r"); }
    expect(down).toContain("drop table public.agent_count_baselines;");
  });
  it("checks the restored commands by a digest of the whole body 0172 gave them", () => {
    const source = read("supabase", "migrations", "0172_agent_count_proposals.sql"), seed = read("supabase", "tests", "0196_roundtrip_seed.sql");
    for (const name of ["agent_internal.count_propose", "agent_internal.count_confirm"]) {
      const open = source.indexOf("$$", source.indexOf(`create function ${name}(`)) + 2;
      expect(seed, name).toContain(createHash("md5").update(source.slice(open, source.indexOf("$$", open))).digest("hex"));
    }
  });
  it("is covered by the forward suite and a rollback pair", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql`,
      seed: "supabase/tests/0196_roundtrip_seed.sql", check: "supabase/tests/0196_roundtrip_check.sql" });
    // Its table refers to the proposals of 0170, so that round trip takes 0196 down first.
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS.find(({ name }) => name.startsWith("0170_"))).toMatchObject({ unwind: [`supabase/migrations/down/${NAME}.down.sql`] });
  });
});
