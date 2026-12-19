import { afterAll, describe, expect, it } from "vitest";

import { CLEARING_BASE, CLEARING_CASES, CLEARING_CONTENTS, type ClearingCase } from "./agent-action-map.clearing";
import { coverageFailures, discoverWriteFiles, routeMethodFailures } from "./agent-action-map.helpers";
import { probeRoots } from "./agent-action-map.probe";

// Each case runs in a temporary directory with the repo layout. No file is written inside the real src/.
const probes = probeRoots();
afterAll(probes.cleanup);

type Result = Readonly<{ kind: "passes" } | { kind: "fails"; failures: readonly string[] } | { kind: "throws"; code: unknown }>;

function run(c: ClearingCase): Result {
  const files = Object.fromEntries(
    [[CLEARING_BASE.file, CLEARING_BASE.content] as const, ...Object.entries(c.files)].map(([file, name]) => [file, CLEARING_CONTENTS[name].text]),
  );
  const root = probes.make(files);
  const rows = [CLEARING_BASE.row, ...c.rows];
  try {
    const failures = [...coverageFailures(discoverWriteFiles(root), rows, c.outside), ...routeMethodFailures(root, rows, c.outside)];
    return failures.length === 0 ? { kind: "passes" } : { kind: "fails", failures };
  } catch (error) {
    return { kind: "throws", code: (error as { code?: unknown }).code };
  }
}

describe("clearing cases: each case in the doc's table is run and has the stated outcome", () => {
  it("has unique labels and no case whose files hold the base route file", () => {
    expect(new Set(CLEARING_CASES.map((c) => c.label)).size).toBe(CLEARING_CASES.length);
    expect(CLEARING_CASES.filter((c) => CLEARING_BASE.file in c.files)).toEqual([]);
  });

  it("has unique summaries for the exact-text list", () => {
    const summaries = Object.values(CLEARING_CONTENTS).map((c) => c.summary);
    expect(new Set(summaries).size).toBe(summaries.length);
  });

  it("passes the base route file and its row alone", () => {
    expect(run({ label: "base", files: {}, rows: [], outside: [], expected: { kind: "passes" } })).toEqual({ kind: "passes" });
  });

  it.each(CLEARING_CASES.map((c) => [c.label, c] as const))("%s", (_label, c) => {
    expect(run(c)).toEqual(c.expected);
  });
});
