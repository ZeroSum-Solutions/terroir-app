import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0195. They read SQL text; the pgTAP suite proves behaviour on a database. */
const read = (...path: string[]) => readFileSync(join(process.cwd(), ...path), "utf8");
const NAME = "0195_undo_after_other_place";
const up = read("supabase", "migrations", `${NAME}.sql`), down = read("supabase", "migrations", "down", `${NAME}.down.sql`);
const code = up.split("\n").filter(line => !line.startsWith("--")).join("\n");
const runbook = read("docs", "runbooks", "rebuild-release.md");
const section = runbook.slice(runbook.indexOf("### Migration 0195"), runbook.indexOf("## Release approval checklist"));
const INNER = "agent_internal.count_undo_eligible_before_other_places";

describe("migration 0195", () => {
  it("keeps the 0172 check behind a new name and adds one condition to it", () => {
    expect(code).toContain("alter function agent_internal.count_undo_eligible(public.agent_proposals) rename to count_undo_eligible_before_other_places;");
    expect(code).toContain(`select ${INNER}(p) and not agent_internal.count_other_place(p)`);
    expect(code).not.toContain("create or replace");
  });
  it("looks at later counts of the proposal's own deliveries at other places that stand, in commit order", () => {
    expect(code).toContain("e.event_kind in ('sealed_count','count')");
    expect(code).toContain("eo.committed_at>o.committed_at");
    expect(code).toContain("stock_internal.count_stands(eo.id)");
    expect(code).toContain("o.operation_key=p.operation_key");
    expect(code).toContain("(y->>'custodyLocationId')::uuid=e.custody_location_id");
  });
  it("keeps the settings and closes both functions to every API role", () => {
    expect(code.match(/language sql stable security definer set search_path='' as \$\$/g)).toHaveLength(2);
    for (const fn of [`${INNER}(public.agent_proposals)`, "agent_internal.count_undo_eligible(public.agent_proposals)", "agent_internal.count_other_place(public.agent_proposals)"])
      expect(code).toContain(`revoke all on function ${fn} from public,anon,authenticated,service_role;`);
    expect(code).not.toMatch(/grant execute/);
  });
  it("is taken back by a down file that restores the name", () => {
    expect(down).toContain("drop function agent_internal.count_undo_eligible(public.agent_proposals);");
    expect(down).toContain(`alter function ${INNER}(public.agent_proposals) rename to count_undo_eligible;`);
    expect(down).toContain("drop function agent_internal.count_other_place(public.agent_proposals);");
    for (const text of [up, down]) expect(text).not.toContain("\r");
  });
  it("is covered by the forward suite and a rollback pair", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
  it("keeps the undo command's refusal code and says in the runbook what stays open", () => {
    expect(read("supabase", "migrations", "0172_agent_count_proposals.sql")).toContain("AGENT_COUNT_UNDO_UNAVAILABLE");
    expect(section).toMatch(/AGENT_COUNT_UNDO_UNAVAILABLE/);
    expect(section).toMatch(/Known limit/);
    expect(section).toMatch(/down file/i);
  });
});
