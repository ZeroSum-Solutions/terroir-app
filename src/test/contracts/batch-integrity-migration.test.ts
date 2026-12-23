import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Source checks on migration 0184. They read SQL text; only the pgTAP suite can prove behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const NAME = "0184_batch_integrity.sql", BEFORE = "0178_batch_setup_and_move.sql";
const up = sql("migrations", NAME), down = sql("migrations", "down", NAME.replace(".sql", ".down.sql")), suite = sql("tests", NAME);
function section(text: string, from: string, to: string): string {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
}
const body = (text: string, name: string) => section(text, `function stock_internal.${name}(`, "end $$;");
/** Asserts that each fragment comes after the one before it. */
function expectOrder(text: string, fragments: string[]) {
  let from = 0;
  for (const fragment of fragments) {
    const at = text.indexOf(fragment, from);
    expect(at, fragment).toBeGreaterThanOrEqual(from);
    from = at + fragment.length;
  }
}

describe("migration 0184 against its sources", () => {
  it("refuses the down file outside read committed before any query", () => {
    const code = down.replace(/^--.*\n/gm, "");
    expect(code.startsWith("do $isolation$begin\n if current_setting('transaction_isolation')<>'read committed' then")).toBe(true);
    expectOrder(code, ["GIVEN_UP_KEYS_DOWN_REQUIRES_READ_COMMITTED", "grant_membership_gate(true)", "lock table", "GIVEN_UP_KEYS_DOWN_REQUIRES_NO_ROWS", "drop function"]);
  });
  it("tests the down file's own row guard, word for word", () => {
    const guard = section(down, "do $$begin", "end $$;");
    expect(guard).toContain("GIVEN_UP_KEYS_DOWN_REQUIRES_NO_ROWS");
    expect(section(suite, "$down$do $$begin", "end $$;")).toBe(`$down$${guard}`);
  });
  it("puts the 0178 checks back exactly", () => {
    const before = sql("migrations", BEFORE);
    for (const name of ["check_setup_batch", "check_batch_move"]) expect(body(down, name)).toBe(body(before, name));
  });
  it("drops every index it adds, alone or with its table", () => {
    const indexes = [...up.matchAll(/create index (\w+) on public\.(\w+)/g)];
    expect(indexes).toHaveLength(4);
    for (const [, index, table] of indexes) {
      expect(down).toContain(table === "pilot_given_up_keys" ? `drop table public.${table};` : `drop index public.${index};`);
    }
  });
  it("settles under the locks of the batch commands, and reads the caller's own given-up key first", () => {
    expectOrder(section(up, "create function public.pilot_settle_batch(", "end $$;"), [
      "grant_membership_gate(false)", "from public.actors a", "for share", "from public.scope_grants sg", "sg.revoked_at is null", "for no key update",
      "from public.tenants tenant", "for no key update", "from public.venues venue", "for no key update", "current_actor_id() is distinct from actor_ref",
      "from public.pilot_given_up_keys", "stock_internal.replay_physical(", "insert into public.pilot_given_up_keys",
    ]);
  });
  it("counts a single set-up as earlier only when its time is before the batch", () => {
    expect(up).toContain("single.committed_at<o.committed_at");
    expect(up).not.toContain("committed_at<=");
  });
});
