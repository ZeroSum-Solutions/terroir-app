import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { WINES_HOURLY_ALLOWANCES, winesCommandSchema } from "@/domains/pilot/wines/port";

/** The commands of `supabase/tests/0239_wine_merges.sql`, tried with the rules of the port. */
const suite = readFileSync("supabase/tests/0239_wine_merges.sql", "utf8");
const lines = suite.slice(suite.indexOf("\n-- shapes\n") + 11, suite.indexOf("-- end of shapes")).trim().split("\n");
const shapes = lines.map((line) => { const [, json, fits] = /^\s*\('(.+)',(true|false)\)[,;]$/.exec(line) ?? []; return [json!, fits === "true"] as const; });
const ids: Record<string, string> = { M: "f2390000-0000-4000-8000-000000000001", W: "f2390000-0000-4000-8000-000000000002", V: "a".repeat(64) };

it("finds every command", () => { expect(shapes.filter(([json]) => json === undefined)).toEqual([]); expect(shapes.length).toBe(25); });

it.each(shapes)("%s", (json, fits) => {
  expect(winesCommandSchema.safeParse(JSON.parse(json.replaceAll(/"([MWV])"/g, (_, name: string) => `"${ids[name]}"`))).success).toBe(fits);
});

it("allows as many suggestions in an hour as the port says", () => {
  const sql = readFileSync("supabase/migrations/0239_wine_merges.sql", "utf8");
  expect(sql).toContain(`insert into public.write_allowances(action,hourly) values('suggest_merge',${WINES_HOURLY_ALLOWANCES.suggest_merge});`);
});
