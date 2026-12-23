import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { batchMoveCommandSchema, DEFAULT_MOVE_REASON, MOVE_BOTTLES_MAX, SETUP_BOTTLES_MAX, SETUP_LOTS_MAX, setupCommandSchema } from "@/domains/custody/batch-move";

/** Source checks on migration 0178. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const NAME = "0178_batch_setup_and_move.sql";
const up = sql("migrations", NAME), down = sql("migrations", "down", NAME.replace(".sql", ".down.sql")), suite = sql("tests", NAME);
const quoted = (text: string) => [...text.matchAll(/'([a-zA-Z_]\w*)'/g)].map((match) => match[1]);
function section(text: string, from: string, to: string): string {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
}
const kinds = (text: string) => quoted(section(text, "add constraint stock_operations_kind_check check", ";"));

const created = [...up.matchAll(/create\s+(?:or\s+replace\s+)?function\s+((?:public|stock_internal)\.\w+)\s*\(/gi)].map((match) => match[1]);

describe("migration 0178 against its sources", () => {
  it("keeps every earlier operation kind, adds two, and the down file puts the old list back", () => {
    const before = kinds(sql("migrations", "0176_service_write_offs.sql"));
    expect(before.length).toBeGreaterThan(15);
    expect(kinds(up)).toEqual([...before, "physical_materialize_batch", "venue_sealed_batch_move"]);
    expect(kinds(down)).toEqual(before);
  });
  it("tests the down file's own guard, word for word", () => {
    const guard = section(down, "do $$begin", "end $$;");
    expect(guard).toContain("BATCH_MOVES_DOWN_REQUIRES_NO_ROWS");
    expect(section(suite, "do $$begin", "end $$;")).toBe(guard);
  });
  it("names the command keys in the order the domain contract writes them, with the same limits", () => {
    expect(quoted(section(up, "expected_keys text[]:=array[", "]"))).toEqual(Object.keys(batchMoveCommandSchema.shape));
    expect(Object.keys(setupCommandSchema.shape)).toEqual(["version", "lotIds"]);
    expect(up).toContain(`jsonb_array_length(c->'lotIds') not between 1 and ${SETUP_LOTS_MAX}`);
    expect(up).toContain(`(c->>'quantity')::integer>${MOVE_BOTTLES_MAX}`);
    expect(up).toContain(`if new_total>${SETUP_BOTTLES_MAX} then`);
    expect(suite).toContain(`'reason','${DEFAULT_MOVE_REASON}'`);
  });
  it("leaves the single commands alone and wraps the ledger check instead of rewriting it", () => {
    expect(up).not.toMatch(/function public\.(pilot_materialize_bottles|pilot_commit_venue_place|pilot_commit_physical_service)\(/);
    expect(up).toContain("alter function stock_internal.check_operation(uuid) rename to check_operation_before_batches");
    expect(down).toContain("alter function stock_internal.check_operation_before_batches(uuid) rename to check_operation");
    expect(up).toContain("perform stock_internal.check_operation_before_batches(p_id);");
    expect(created).toHaveLength([...up.matchAll(/\bfunction\s+[\w.]+\([^;]*?\breturns\b/gi)].length);
    for (const name of created) expect(down).toContain(`drop function ${name}(`);
  });
  it("lets only signed-in people run the two commands", () => {
    const grants = [...up.matchAll(/^\s*grant\b[\s\S]*?;/gim)].map((match) => match[0]);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatch(/pilot_materialize_bottles_batch\([^)]*\),public\.pilot_commit_batch_move\([^)]*\) to authenticated;$/);
    const revoked = section(up, "revoke all on function", ";");
    expect(revoked).toContain("from public,anon,authenticated,service_role");
    for (const name of created) expect(revoked).toContain(`${name}(`);
  });
});
