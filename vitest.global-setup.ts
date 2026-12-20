// Report absent live-database configuration for both local and source-only CI runs.
// This scans known suites, not executed test results: a scoped run may omit them
// entirely. The banner cannot certify whether any selected live suite executed.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const LIVE_DB_MARKER = "const hasLiveDb";
const YELLOW = "\u001b[33m";
const RESET = "\u001b[0m";

function findLiveDbSuites(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      findLiveDbSuites(full, out);
    } else if (/\.test\.tsx?$/.test(entry)) {
      // Read-only scan: cheap enough at this repo's size, and it cannot drift
      // out of date the way a hard-coded list of suite paths would.
      if (readFileSync(full, "utf8").includes(LIVE_DB_MARKER)) {
        out.push(path.relative(process.cwd(), full));
      }
    }
  }
  return out;
}

export default function setup() {
  const hasLiveDb = Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
      process.env.SUPABASE_SERVICE_ROLE_KEY,
  );

  return () => {
    if (hasLiveDb) return;

    const srcDir = path.resolve(process.cwd(), "src");
    if (!existsSync(srcDir)) return;

    const suites = findLiveDbSuites(srcDir).sort();
    if (suites.length === 0) return;

    process.stderr.write(
      [
        "",
        YELLOW + "-".repeat(74),
        "  LIVE-DATABASE EXECUTION IS NOT ESTABLISHED BY THIS SOURCE RUN.",
        "-".repeat(74),
        `  ${suites.length} known live-database suite(s) require a separately configured`,
        "  isolated candidate stack. This inventory is not a list of test results:",
        "  suites may be outside the selected scope or skipped without a database.",
        "",
        ...suites.map((s) => `    - ${s}`),
        "",
        "  These suites are withheld until ported: read \"Refused today\" under",
        "  \"Prepared wrappers and disabled bootstrap\" in",
        "  docs/runbooks/local-stack.md before claiming live-database proof.",
        "  Preserve other projects; do not run inherited bootstrap/seed recipes",
        "  or use hosted credentials to make this source-only gate green.",
        "  Selected live suites can fail in CI without a stack. Their omission",
        "  from a scoped source run does not establish their execution.",
        "-".repeat(74) + RESET,
        "",
      ].join("\n"),
    );
  };
}
