import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

import { DIR, OUT, buildSnapshot } from "../../../scripts/build-schema-snapshot.mjs";
import { runBounded } from "../bounded-child";

const SCRIPT = join(process.cwd(), "scripts", "build-schema-snapshot.mjs");
// Bound for one run (see src/test/bounded-child.ts): short runs get an 8 s floor for scheduling noise.
const BUILDER_BOUND_MS = 8_000;

/** Migration name to its text, so a stale snapshot fails with file names, not a diff of 1.4 MB. */
function sections(snapshot: string) {
  const parts = snapshot.split(/^-- === (\S+\.sql) ===\n/m);
  return new Map(
    parts.slice(1).flatMap((name, index, all) =>
      index % 2 === 0 ? [[name, all[index + 1].trimEnd()] as const] : [],
    ),
  );
}

describe("schema snapshot", () => {
  test("the committed snapshot is the one the migrations build", () => {
    const committed = readFileSync(join(process.cwd(), OUT), "utf8");
    const { body } = buildSnapshot(join(process.cwd(), DIR));

    const [before, after] = [sections(committed), sections(body)];
    const stale = [...new Set([...before.keys(), ...after.keys()])].filter(
      (name) => before.get(name) !== after.get(name),
    );
    expect(stale, "run `pnpm snapshot` and commit the result").toEqual([]);
    expect(committed === body, "run `pnpm snapshot` and commit the result").toBe(true);
  });

  test("the builder joins the forward migrations in name order and nothing else", () => {
    const root = mkdtempSync(join(tmpdir(), "terroir-snapshot-"));
    try {
      mkdirSync(join(root, "down"));
      writeFileSync(join(root, "down", "0001_a.down.sql"), "drop table a;\n");
      writeFileSync(join(root, "0002_b.sql"), "select 2;\n");
      writeFileSync(join(root, "0001_a.sql"), "select 1;\n");
      writeFileSync(join(root, "README.md"), "notes\n");

      expect(buildSnapshot(root)).toEqual({
        body: "-- === 0001_a.sql ===\nselect 1;\n\n-- === 0002_b.sql ===\nselect 2;\n",
        count: 2,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the command writes the snapshot, also when it is called through a link", () => {
    const root = mkdtempSync(join(tmpdir(), "terroir-snapshot-"));
    try {
      mkdirSync(join(root, DIR), { recursive: true });
      writeFileSync(join(root, DIR, "0001_a.sql"), "select 1;\n");
      const link = join(root, "link.mjs");
      symlinkSync(SCRIPT, link);
      for (const script of [SCRIPT, link]) {
        writeFileSync(join(root, OUT), "stale");
        const result = runBounded(process.execPath, [script], BUILDER_BOUND_MS, { cwd: root });
        expect(result.stderr).toBe("");
        expect(result.status, script).toBe(0);
        expect(readFileSync(join(root, OUT), "utf8"), script).toBe("-- === 0001_a.sql ===\nselect 1;\n");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
