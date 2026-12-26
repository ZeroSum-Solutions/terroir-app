import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { parseMigrationManifest } from "../../../scripts/check-migration-manifest.mjs";

const MIGRATIONS = join(process.cwd(), "supabase/migrations");
const MANIFEST = join(process.cwd(), "docs/plans/2026-08-24-visual-wine-platform-spec-list.md");
/** Rows of the old restaurant model: never built, kept in the manifest so nobody reuses a number. */
const SUPERSEDED = Array.from({ length: 15 }, (_, index) => String(112 + index).padStart(4, "0"));
/** The last migration before the consumer build. Every later number lands in order. */
const LAST_BEFORE_CONSUMER = 197;
/** How many migrations there are up to that one. They are never removed, and a gap such as 0180 is never filled. */
const COUNT_BEFORE_CONSUMER = 163;

const numbers = (folder: string) =>
  readdirSync(folder).flatMap((file) => file.match(/^(\d{4})_.+\.sql$/)?.[1] ?? []).sort();

const forward = numbers(MIGRATIONS);
const manifestText = readFileSync(MANIFEST, "utf8");
const manifest = parseMigrationManifest(manifestText);

describe("migration numbers", () => {
  test("0112 to 0126 stay superseded in the manifest and have no file", () => {
    for (const number of SUPERSEDED) {
      const row = manifestText.split("\n").find((line) => line.startsWith(`| ${number} |`));
      expect(row, number).toMatch(/\| \*\*Superseded 2026-12-26, never built\.\*\* /);
    }
    const taken = new Set([...forward, ...numbers(join(MIGRATIONS, "down"))]);
    expect(SUPERSEDED.filter((number) => taken.has(number))).toEqual([]);
  });

  test("a new migration takes the next number and never fills an old gap", () => {
    // db:migrate refuses a database whose history is not an exact prefix of the checkout.
    expect(forward.filter((number) => Number(number) <= LAST_BEFORE_CONSUMER)).toHaveLength(COUNT_BEFORE_CONSUMER);
    const consumer = forward.map(Number).filter((number) => number > LAST_BEFORE_CONSUMER);
    expect(consumer).toEqual(consumer.map((_, index) => LAST_BEFORE_CONSUMER + 1 + index));
  });

  test("a consumer manifest row lands together with its migration", () => {
    const rows = [...manifest.keys()].filter((number) => Number(number) > LAST_BEFORE_CONSUMER);
    expect(rows).toEqual(forward.filter((number) => Number(number) > LAST_BEFORE_CONSUMER));
  });
});
