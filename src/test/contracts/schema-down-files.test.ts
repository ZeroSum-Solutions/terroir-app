import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

import { runBounded } from "../bounded-child";

const checkerPath = join(process.cwd(), "scripts", "check-down-migrations.mjs");
// Bound for one checker run (see src/test/bounded-child.ts): it took 0.04 s under a
// full local run; short runs get an 8 s floor for scheduling noise.
const CHECKER_BOUND_MS = 8_000;

test("every real migration has its down file and a version of its own", () => {
  const result = runBounded(process.execPath, [checkerPath], CHECKER_BOUND_MS, {
    cwd: process.cwd(),
  });

  expect(result.stderr).toBe("");
  expect(result.status).toBe(0);
  expect(result.stdout).toMatch(/^All \d{3,} forward migration\(s\) from 0011 onward have a paired down/);
});

test("the migrations folder holds nothing that the checks would skip", () => {
  // The checker and the snapshot builder read only *.sql, so another name would never be applied or noticed.
  const migrations = join(process.cwd(), "supabase", "migrations");
  const skipped = (folder: string, name: RegExp) => readdirSync(folder).filter((entry) => !name.test(entry));
  expect(skipped(migrations, /^(\d{4}_[a-z0-9_]+\.sql|down)$/)).toEqual([]);
  expect(skipped(join(migrations, "down"), /^(\d{4}_[a-z0-9_]+\.down\.sql|README\.md)$/)).toEqual([]);
});

test("the checker names a migration that has no down file", () => {
  const root = mkdtempSync(join(tmpdir(), "terroir-downs-"));
  try {
    const forward = join(root, "supabase", "migrations");
    mkdirSync(join(forward, "down"), { recursive: true });
    writeFileSync(join(forward, "0011_kept.sql"), "select 1;\n");
    writeFileSync(join(forward, "down", "0011_kept.down.sql"), "select 1;\n");
    writeFileSync(join(forward, "0012_alone.sql"), "select 1;\n");

    const result = runBounded(process.execPath, [checkerPath], CHECKER_BOUND_MS, { cwd: root });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("0012_alone.down.sql");
    expect(result.stderr).not.toContain("0011_kept");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
