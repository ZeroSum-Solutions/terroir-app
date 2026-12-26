#!/usr/bin/env node
// BND-012 — Build supabase/schema.snapshot.sql from the migrations dir.
//
// Usage:
//   node scripts/build-schema-snapshot.mjs           (from terroir/)
//   pnpm run snapshot                                (via package.json)
//
// The snapshot is a deterministic concatenation of every .sql file in
// supabase/migrations/ sorted alphabetically, with a header line naming
// each file. src/test/contracts/schema-snapshot.test.ts rebuilds it in CI and
// fails when the committed copy differs: a migration was added or changed
// without `pnpm snapshot`. `pnpm snapshot:check` does the same by hand.

import { readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const DIR = "supabase/migrations";
export const OUT = "supabase/schema.snapshot.sql";

/** The snapshot text for a migrations folder, and how many files are in it. */
export function buildSnapshot(dir = DIR) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const body = files
    .map((f) => `-- === ${f} ===\n${readFileSync(join(dir, f), "utf8")}`)
    .join("\n");
  return { body, count: files.length };
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { body, count } = buildSnapshot();
  writeFileSync(OUT, body);
  console.log(`Wrote ${OUT} (${count} migrations, ${body.length} bytes)`);
}
