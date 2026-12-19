// @vitest-environment node
//
// scripts/run-live-import-timing.ts holds a service-role key and writes rows, so it
// takes the same exact target check as the privileged live suites: the verified
// candidate API inside a verified run. A host name that merely contains a loopback
// address, or the candidate API with no verification marker, is refused before the
// script reads its CSV or builds a client.
import { join } from "node:path";

import { describe, expect, test } from "vitest";

import { REPO_ROOT } from "../../../scripts/local/candidate-target.mjs";
import { runBounded } from "../bounded-child";

// Each refusal took 0.2 s under a full local run; the bound is the 8 s floor for short
// children (src/test/bounded-child.ts), well inside the 60 s test timeout.
function runScript(url: string) {
  return runBounded(process.execPath, ["--import", "tsx", join(REPO_ROOT, "scripts/run-live-import-timing.ts"), "no-such-file.csv"], 8_000, {
    cwd: REPO_ROOT,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NEXT_PUBLIC_SUPABASE_URL: url,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "synthetic-publishable",
      SUPABASE_SERVICE_ROLE_KEY: "synthetic-service-role",
    } as unknown as NodeJS.ProcessEnv,
  });
}

describe("the live import timing script", () => {
  test.each([
    "http://127.0.0.1.attacker.example:58321",
    "http://localhost.attacker.example:58321",
    "http://127.0.0.1:54321",
    "http://127.0.0.1:58321",
  ])("refuses %s before it reads the CSV", (url) => {
    const result = runScript(url);
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/^Refusing to run: Live-database suites refuse/m);
    expect(result.stderr).not.toMatch(/CSV not found/);
  }, 60_000);
});
