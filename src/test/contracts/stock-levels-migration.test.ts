import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isStockLevelRefusal, MAX_STOCK_LEVEL } from "@/domains/pilot/stock-levels/contract";

/** Source checks on migration 0183. They read SQL text without its comments; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const code = (text: string) => text.replace(/--[^\n]*/g, "");
const up = code(sql("migrations", "0183_pilot_stock_levels.sql")), down = code(sql("migrations", "down", "0183_pilot_stock_levels.down.sql"));
const suite = sql("tests", "pilot_stock_levels.test.sql"), howTo = sql("migrations", "down", "README.md");
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
};
const guard = between(down, "do $$begin", "end $$;");

describe("migration 0183", () => {
  it("shares the largest level with the contract, in the level, both history columns and the command check", () => {
    const range = `between 1 and ${MAX_STOCK_LEVEL}`;
    const levels = between(up, "create table public.pilot_stock_levels", "\n);"), changes = between(up, "create table public.pilot_stock_level_changes", "\n);");
    expect(levels).toContain(`check(min_packages ${range})`);
    expect(changes).toContain(`check(min_packages_before ${range})`);
    expect(changes).toContain(`check(min_packages_after ${range})`);
    expect(between(up, "create function public.pilot_save_stock_level", "end $$;")).toContain(`p_min_packages not ${range}`);
  });
  it("gives no wine a level by default", () => {
    expect(between(up, "create table public.pilot_stock_levels", "\n);")).not.toMatch(/min_packages[^,]*\bdefault\b/i);
    expect(up).not.toMatch(/\bset\s+default\b/i);
  });
  it("raises only refusals the app has words for", () => {
    const functions = [...up.matchAll(/create function [\s\S]*?\$\$;/gi)].map((match) => match[0]).join("\n");
    const raised = [...functions.matchAll(/message\s*=\s*'([^']*)'/gi)].map((match) => match[1]);
    expect(raised.length).toBeGreaterThan(3);
    expect(raised.length).toBe(functions.match(/raise exception/gi)?.length);
    expect(raised.filter((name) => !isStockLevelRefusal(name))).toEqual([]);
  });
  it("locks and refuses in its down file before anything is dropped", () => {
    const steps = [down.indexOf("grant_membership_gate(true)"), down.indexOf("lock table"), down.indexOf("STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS")];
    expect(steps.every((at) => at >= 0)).toBe(true);
    expect(Math.min(...[...down.matchAll(/\b(drop|delete|truncate|alter)\b/gi)].map((match) => match.index))).toBeGreaterThan(Math.max(...steps));
    expect(guard).toContain("select 1 from public.pilot_stock_levels)");
    expect(guard).toContain("select 1 from public.pilot_stock_level_changes)");
  });
  it("is rolled back in one transaction that stops at the first error", () => {
    const commands = howTo.split("\n").filter((line) => line.startsWith("psql "));
    expect(commands).toHaveLength(1);
    expect(commands[0]).toContain("-v ON_ERROR_STOP=1 --single-transaction -f ");
  });
  it("tests the down file's own guard, word for word", () => {
    const copies = suite.split("do $$begin").slice(1).map((rest) => `do $$begin${rest.slice(0, rest.indexOf("end $$;"))}`);
    expect(copies).toEqual([guard, guard]);
  });
});
