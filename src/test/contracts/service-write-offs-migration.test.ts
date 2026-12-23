import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { COMP_REASONS, disposalCommandSchema, pourCompCommandSchema, WRITE_OFF_REASONS } from "@/domains/custody/write-off";

/** Source checks on migration 0176. They read SQL text; the pgTAP suite proves behaviour on a database. */
const root = join(process.cwd(), "supabase");
const sql = (...path: string[]) => readFileSync(join(root, ...path), "utf8");
const NAME = "0176_service_write_offs.sql";
const up = sql("migrations", NAME), down = sql("migrations", "down", NAME.replace(".sql", ".down.sql")), suite = sql("tests", NAME);
const flat = (text: string) => text.replace(/\s+/g, " ").replace(/\s*([(),;=])\s*/g, "$1").trim();
const quoted = (text: string) => [...text.matchAll(/'([a-z_A-Z]+)'/g)].map((match) => match[1]);

function section(text: string, from: string, to: string): string {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
}
const history = (text: string) => section(text, "function public.pilot_read_bottle_history(", "end $history$;").replace(/^create (or replace )?/, "");

/** The last definition of a named check before 0176, as the add constraint statement or the inline column check. */
function earlierCheck(name: string, inline?: string): string {
  let found = "";
  for (const file of readdirSync(join(root, "migrations")).filter((entry) => /^\d{4}_.*\.sql$/.test(entry) && entry < NAME).sort()) {
    const text = sql("migrations", file);
    const at = text.lastIndexOf(`add constraint ${name} check`);
    if (at >= 0) found = text.slice(text.indexOf("check", at + `add constraint ${name}`.length), text.indexOf(";", at));
    else if (inline && text.includes(inline)) found = section(text, inline, "))").replace(inline, "check") + "))";
  }
  if (!found) throw new Error(`no earlier ${name}`);
  return flat(found);
}
const added = (text: string, name: string) => flat(section(text, `add constraint ${name} check`, ";").replace(`add constraint ${name} `, ""));

describe("migration 0176 against its sources", () => {
  const checks: [string, string[], string?][] = [
    ["stock_operations_kind_check", ["bottle_disposal", "pour_comp"]],
    ["stock_movements_kind_check", ["write_off"]],
    ["physical_stock_events_event_kind_check", ["write_off"], "movement_id uuid, event_kind text not null check"],
  ];
  it.each(checks)("%s keeps every earlier kind, adds its own, and the down file puts the old list back", (name, kinds, inline) => {
    const before = earlierCheck(name, inline);
    expect(quoted(before).length).toBeGreaterThan(5);
    expect(new Set(quoted(added(up, name)))).toEqual(new Set([...quoted(before), ...kinds]));
    expect(added(down, name)).toBe(before);
  });
  it("adds only the write_off arm to the movement shape check", () => {
    const before = earlierCheck("stock_movements_check");
    expect(added(down, "stock_movements_check")).toBe(before);
    const arm = /or\(kind='write_off'.*?\)\)(?=or\()/;
    const after = added(up, "stock_movements_check");
    expect(after).toMatch(arm);
    expect(after.replace(arm, "")).toBe(before);
  });
  it("changes the 0165 bottle history only where an undo may point at a write-off, and the down file restores it", () => {
    const original = history(sql("migrations", "0165_bottle_history_read.sql"));
    const [from, to] = ["not in ('pour','waste')", "not in ('pour','waste','write_off')"];
    expect(original.split(from)).toHaveLength(3);
    expect(history(up)).toBe(original.replaceAll(from, to));
    expect(history(down)).toBe(original);
  });
  it("tests the down file's own guard, word for word", () => {
    const guard = section(down, "do $$begin", "end $$;");
    expect(guard).toContain("WRITE_OFFS_DOWN_REQUIRES_NO_ROWS");
    expect(section(suite, "do $$begin", "end $$;")).toBe(guard);
  });
  it("repeats command keys in the order the domain contract writes them", () => {
    const fields = section(up, "create function stock_internal.disposal_fields", "end $$;").split("select array[")[1];
    const [common, writeOff, undo] = [fields.split("]||case")[0], fields.split("when 'write_off' then ")[1].split("]")[0], fields.split("when 'undo' then ")[1].split("]")[0]].map(quoted);
    const extra: Record<string, string[]> = { write_off: writeOff, sell_bottle: [], undo };
    expect(disposalCommandSchema.options.map((option) => option.shape.kind.value).sort()).toEqual(Object.keys(extra).sort());
    for (const option of disposalCommandSchema.options) expect(Object.keys(option.shape)).toEqual([...common, ...extra[option.shape.kind.value]]);
    expect(quoted(section(up, "create function stock_internal.pour_comp_fields", "$$;").split("select array")[1])).toEqual(Object.keys(pourCompCommandSchema.shape));
  });
  it("shares its reason lists with the domain contract", () => {
    const list = (reasons: readonly string[]) => reasons.map((reason) => `'${reason}'`).join(",");
    const count = (text: string) => up.split(text).length - 1;
    // Command, integrity check and stored-row constraint each name the list once.
    expect(count(list(WRITE_OFF_REASONS))).toBe(3);
    expect(count(list(COMP_REASONS))).toBe(3);
  });
});

/** 0177 replaces three 0176 functions. Everything outside the named guards must stay 0176, word for word. */
describe("migration 0177 against 0176", () => {
  const next = sql("migrations", "0177_write_off_guards.sql"), back = sql("migrations", "down", "0177_write_off_guards.down.sql");
  const body = (text: string, name: string, end: string) => section(text, `function ${name}(`, end);
  const replaced: [string, string, string[]][] = [
    ["stock_internal.reason_note_valid", "$$;", ["p_command->>'note' ~ '[^[:space:]]'"]],
    ["public.pilot_commit_write_off", "end $$;", ["counted.event_kind='sealed_count'", "counted.recorded_at>=original.recorded_at",
      "(counted.after_state->>'packageCount')::bigint>(counted.before_state->>'packageCount')::bigint"]],
    ["stock_internal.check_bottle_disposal", "end $$;", ["public.stock_conversions", "m.receipt_id is distinct from lineage", "e.occurred_at is distinct from o.committed_at"]],
  ];
  it.each(replaced)("%s adds only its guard, and the down file puts 0176 back", (name, end, guards) => {
    const before = body(up, name, end), after = body(next, name, end);
    expect(body(back, name, end)).toBe(before);
    for (const guard of guards) { expect(after).toContain(guard); expect(before).not.toContain(guard); }
    // The guards add lines or widen a line; no other 0176 line may go.
    const kept = new Set(after.split("\n")), gone = before.split("\n").filter((line) => !kept.has(line));
    expect(gone.length).toBeLessThanOrEqual(4);
  });
  it("restores the 0176 comp note check", () => {
    expect(back).toContain(section(up, "check(note is null or", ",\n"));
    expect(next).toContain("check(note is null or (note ~ '[^[:space:]]' and char_length(note)<=500)) not valid;");
  });
});
