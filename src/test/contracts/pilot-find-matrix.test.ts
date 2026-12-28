// How well a wine fits typed words, once in SQL and once in the version in memory. The rows are those that supabase/tests/0215_find_wines.sql
// holds the database to, so a rule that changes on one side only fails here or there.
import { readFileSync } from "node:fs";

import { expect, it } from "vitest";
import { z } from "zod";

import { fitOf } from "@/domains/pilot/wines/fit";
import { typedWineSchema, vintageSchema } from "@/domains/pilot/wines/port";

const suite = readFileSync("supabase/tests/0215_find_wines.sql", "utf8");
const between = (name: string) => suite.slice(suite.indexOf(` -- ${name}\n`), suite.indexOf(` -- end of ${name}`)).split("\n").slice(1).filter(Boolean);
const wineSchema = typedWineSchema.extend({ vintages: z.array(vintageSchema) });
const unquote = (text: string) => text.replaceAll("''", "'");

const wines = new Map(between("wines").map((line) => {
  const [, key, wine] = /^ \('(\w+)','(.*)'\)[,;]$/u.exec(line) ?? [];
  return [key, wineSchema.parse(JSON.parse(unquote(wine ?? "")))] as const;
}));
const rows = between("fits").map((line) => {
  const [, words, key, fit, missing, others] = /^ \('((?:[^']|'')+)','(\w+)',(?:'(\w+)'|null),(\d+|null),(\d+|null)\)[,;]$/u.exec(line) ?? [];
  return { words: unquote(words ?? ""), key, fits: fit === undefined ? null : { fit, missing: Number(missing), others: Number(others) } };
});

it("reads every wine and every row", () => {
  expect(wines.size).toBe(7);
  expect(rows).toHaveLength(42);
  expect(rows.filter(({ key }) => !wines.has(key))).toEqual([]);
});

it.each(rows)("$words for $key: the version in memory says the same as the database", ({ words, key, fits }) => {
  const { vintages, ...wine } = wines.get(key)!;
  expect(fitOf(words, wine, vintages)).toEqual(fits);
});
