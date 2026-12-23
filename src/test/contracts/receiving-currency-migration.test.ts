import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Source checks on migration 0185. They read SQL text; the pgTAP suite proves behaviour on a database.
 *
 * 0185 replaces two whole functions, so a body copied from an older version would silently undo a later change. The
 * earlier version is looked up here, never named: a migration numbered below 0185 that also changes one of these
 * functions makes this file fail until 0185 is rebuilt on it.
 */
const dir = join(process.cwd(), "supabase", "migrations");
const read = (...path: string[]) => { const file = join(dir, ...path); return existsSync(file) ? readFileSync(file, "utf8") : ""; };
const NAME = "0185_receiving_currency";
const up = read(`${NAME}.sql`), down = read("down", `${NAME}.down.sql`);
// 0155 moved the first writer out of public and gave it the name it has now.
const RENAMED_IN = "0155";
const COMMIT = "stock_internal.pilot_commit_receipt_v1", DRAFT = "public.pilot_write_receiving_cost_draft";

/** The text between the function's own quotes, exactly as PostgreSQL stores it. */
function bodyOf(text: string, name: string): string | null {
  const head = new RegExp(`create (?:or replace )?function ${name.replace(/\./g, "\\.")}\\(`, "gi");
  let start = -1;
  for (const match of text.matchAll(head)) start = match.index;
  if (start < 0) return null;
  const quote = /\bas (\$[a-z_]*\$)/i.exec(text.slice(start));
  if (!quote) throw new Error(`no body: ${name}`);
  const from = start + quote.index + quote[0].length;
  return text.slice(from, text.indexOf(quote[1], from));
}
function earlierBody(name: string): string {
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql") && file < NAME).sort().reverse();
  for (const file of files) {
    const text = read(file);
    const body = bodyOf(text, name) ?? (name === COMMIT && file < RENAMED_IN ? bodyOf(text, "public.pilot_commit_receipt") : null);
    if (body !== null) return body;
  }
  throw new Error(`no earlier version: ${name}`);
}
/** The lines `after` has on top of `before`, or null when a line of `before` was changed, moved or lost. */
function added(before: string, after: string): string[] | null {
  const old = before.split("\n"), extra: string[] = [];
  let at = 0;
  for (const line of after.split("\n")) { if (at < old.length && line === old[at]) at += 1; else extra.push(line.trim()); }
  return at === old.length ? extra : null;
}

describe("migration 0185", () => {
  it.each([COMMIT, DRAFT])("the down file puts back the latest earlier %s", (name) => {
    expect(bodyOf(down, name)).toBe(earlierBody(name));
  });
  it("adds only its own check to the recording of a delivery, after a repeated request got its answer", () => {
    expect(added(earlierBody(COMMIT), bodyOf(up, COMMIT) ?? "")).toEqual([
      "-- 0185: a new cost must be in the venue's currency. After the replay above, so an old answer is still given again.",
      "if with_cost then perform stock_internal.assert_venue_currency(p_business_id,p_venue_id,currency_code); end if;",
    ]);
    const body = bodyOf(up, COMMIT)!, check = body.indexOf("assert_venue_currency");
    expect(body.indexOf("return old_op.result")).toBeLessThan(check);
    expect(body.indexOf("insert into")).toBeGreaterThan(check);
  });
  it("adds only its own check to making a delivery ready, and not to typing or giving up", () => {
    expect(added(earlierBody(DRAFT), bodyOf(up, DRAFT) ?? "")).toEqual([
      "-- 0185: nobody gets a delivery ready in a currency that could not be recorded. A delivery already recorded is left alone.",
      "elsif p_value->'cost' is distinct from 'null'::jsonb then",
      "perform stock_internal.assert_venue_currency(p_business_id,p_venue_id,p_value#>>'{cost,currency}');",
    ]);
  });
  it("keeps the check private and takes it away again", () => {
    expect(up).toContain("revoke all on function stock_internal.assert_venue_currency(uuid,uuid,text) from public,anon,authenticated,service_role;");
    expect(down).toContain("drop function stock_internal.assert_venue_currency(uuid,uuid,text);");
    expect(up).not.toMatch(/\bgrant\b[^;]*\bto\b/i);
  });
  it("refuses to be applied before venue settings exist", () => {
    expect(up.indexOf("RECEIVING_CURRENCY_REQUIRES_0179")).toBeGreaterThan(-1);
    expect(up.indexOf("RECEIVING_CURRENCY_REQUIRES_0179")).toBeLessThan(up.toLowerCase().indexOf("create function"));
  });
});
