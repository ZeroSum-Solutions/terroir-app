import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FORWARD_SQL_SUITES, ROLLBACK_ROUNDTRIP_MIGRATIONS } from "../../../scripts/db/sql-suites.mjs";

/** Source checks on migration 0189. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const NAME = "0189_count_reversed_delivery";

const COMMIT = "public.pilot_commit_count", RULE = "agent_internal.count_undo_eligible", VIEW = "agent_internal.count_view";
const LOT = "stock_internal.lot_delivery_reversed", UNDO = "agent_internal.count_undo_reversed", READ = "public.pilot_read_count_deliveries";

/** From the argument list to the end of the body. */
function definition(text: string, name: string): string {
  const start = text.indexOf(`function ${name}(p`), open = text.indexOf("$$", start), close = text.indexOf("$$;", open + 2);
  if (start < 0 || open < 0 || close < 0) throw new Error(`${name} not found`);
  return text.slice(start, close);
}
const without = (text: string, ...added: string[]) => added.reduce((left, part) => {
  expect(left.split(part)).toHaveLength(2);
  return left.replace(part, "");
}, text);

describe("migration 0189", () => {
  const up = sql("migrations", `${NAME}.sql`), down = sql("migrations", "down", `${NAME}.down.sql`);
  const count = sql("migrations", "0168_exact_count_slices.sql"), agent = sql("migrations", "0172_agent_count_proposals.sql");
  const before: Array<[string, string]> = [[COMMIT, definition(count, COMMIT)], [RULE, definition(agent, RULE)], [VIEW, definition(agent, VIEW)]];

  it("checks what the 0168 count command wrote, after its writer returns", () => {
    const after = definition(up, COMMIT), writer = "stock_internal.pilot_commit_count_before_exact_slices(";
    const check = after.slice(after.indexOf(" -- 0189:"), after.indexOf(" return res;\n"));
    expect(after.indexOf(writer)).toBeLessThan(after.indexOf(check));
    expect(check).toContain("res->'replayed' is distinct from 'true'::jsonb");
    expect(check).toContain("errcode='22023',message='PHYSICAL_COUNT_DELIVERY_REVERSED'");
    // The command is never read again here: a bad value in it keeps the writer's own answer.
    expect(check).not.toContain("p_command");
    expect(without(after, check, "res jsonb;", " return res;\n").replace(`res:=${writer}`, `return ${writer}`)).toBe(before[0]![1]);
  });
  it("adds one condition to the 0172 undo rule and one key to its view", () => {
    expect(without(definition(up, RULE), `  and not ${UNDO}(p)\n`)).toBe(before[1]![1]);
    const view = definition(up, VIEW), start = view.indexOf(" ||case when p.status='executed'"), end = view.indexOf(" ||case when not detailed");
    const key = view.slice(start, end);
    expect(key).toContain(`${UNDO}(p)`);
    expect(key).toContain(`'{"undoBlock":"delivery_reversed"}'::jsonb else '{}'::jsonb end`);
    expect(without(view, key)).toBe(before[2]![1]);
  });
  it("puts all three bodies back in the down file and drops the two checks and the read", () => {
    for (const [name, body] of before) expect(definition(down, name)).toBe(body);
    expect(down.match(/^[ \t]*drop .*$/gim)).toEqual([`drop function ${UNDO}(public.agent_proposals);`, `drop function ${LOT}(uuid);`, `drop function ${READ}(uuid,uuid);`]);
    expect(down.match(/^[ \t]*create .*?\(/gim)).toEqual(before.map(([name]) => `create or replace function ${name}(`));
  });
  it("closes the two new checks to everyone and opens the new read to signed-in people only", () => {
    expect(up.match(/^[ \t]*create function .*?\(/gim)).toEqual([`create function ${LOT}(`, `create function ${UNDO}(`, `create function ${READ}(`]);
    expect(up.match(/^[ \t]*create or replace function .*?\(/gim)).toEqual(before.map(([name]) => `create or replace function ${name}(`));
    expect(up.match(/^[ \t]*(grant|revoke|drop|alter) .*$/gim)).toEqual([
      ...[`${LOT}(uuid)`, `${UNDO}(public.agent_proposals)`].map((name) => `revoke execute on function ${name} from public,anon,authenticated,service_role;`),
      `revoke all on function ${READ}(uuid,uuid) from public,anon,authenticated,service_role;`,
      `grant execute on function ${READ}(uuid,uuid) to authenticated;`]);
    expect(down).not.toMatch(/^[ \t]*(grant|revoke|alter) /im);
  });
  it("is covered by the forward and rollback suites", () => {
    expect(FORWARD_SQL_SUITES).toContain(`supabase/tests/${NAME}.sql`);
    expect(ROLLBACK_ROUNDTRIP_MIGRATIONS).toContainEqual({ name: NAME, up: `supabase/migrations/${NAME}.sql`, down: `supabase/migrations/down/${NAME}.down.sql` });
  });
});
