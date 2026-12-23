import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isStockLevelRefusal, MAX_STOCK_LEVEL } from "@/domains/pilot/stock-levels/contract";

/** Source checks on migration 0183. They read SQL text; the pgTAP suite proves behaviour on a database. */
const sql = (...path: string[]) => readFileSync(join(process.cwd(), "supabase", ...path), "utf8");
const up = sql("migrations", "0183_pilot_stock_levels.sql"), down = sql("migrations", "down", "0183_pilot_stock_levels.down.sql"), suite = sql("tests", "pilot_stock_levels.test.sql");
const between = (text: string, from: string, to: string) => {
  const start = text.indexOf(from), end = text.indexOf(to, start + from.length);
  if (start < 0 || end < 0) throw new Error(`section not found: ${from}`);
  return text.slice(start, end);
};

describe("migration 0183", () => {
  it("shares the largest level with the contract, in the table and in the command check", () => {
    expect(up.match(/between 1 and (\d+)/g)).toEqual(Array.from({ length: 2 }, () => `between 1 and ${MAX_STOCK_LEVEL}`));
  });
  it("gives no wine a level by default", () => {
    expect(between(up, "create table public.pilot_stock_levels", "\n);")).not.toMatch(/min_packages[^,]*\bdefault\b/);
  });
  it("raises only refusals the app has words for", () => {
    const raised = [...up.matchAll(/message\s*=\s*'([A-Z_]+)'/g)].map((match) => match[1]).filter((code) => /^(SETUP|STOCK_LEVEL)_/.test(code));
    expect(raised.length).toBeGreaterThan(3);
    expect(raised.filter((code) => !isStockLevelRefusal(code))).toEqual([]);
  });
  it("tests the down file's own guard, word for word", () => {
    const guard = between(down, "do $$begin", "end $$;");
    expect(guard).toContain("STOCK_LEVELS_DOWN_REQUIRES_NO_ROWS");
    expect(between(suite, "do $$begin", "end $$;")).toBe(guard);
  });
});
