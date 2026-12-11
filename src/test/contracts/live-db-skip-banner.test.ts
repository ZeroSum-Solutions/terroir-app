import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import setup from "../../../vitest.global-setup";

// Source-only CI must report missing database evidence just as local checks do.

const LIVE_ENV = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:57321",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
};

function runTeardownCapturingStderr(env: Record<string, string | undefined>) {
  const original = { ...process.env };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }

  let written = "";
  const spy = vi
    .spyOn(process.stderr, "write")
    .mockImplementation((chunk: string | Uint8Array) => {
      written += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString();
      return true;
    });

  try {
    // setup() reads env at call time and returns the teardown that prints.
    setup()();
  } finally {
    spy.mockRestore();
    process.env = original;
  }
  return written;
}

describe("live-DB skip banner", () => {
  let cwd: string;

  beforeEach(() => {
    cwd = process.cwd();
  });

  afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
  });

  test("warns, and names every gated suite, when no live stack is configured", () => {
    const out = runTeardownCapturingStderr({
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      SUPABASE_SERVICE_ROLE_KEY: undefined,
      CI: undefined,
    });

    expect(out).toContain("LIVE-DATABASE EXECUTION IS NOT ESTABLISHED");

    // Named individually rather than counted: a count assertion would keep
    // passing if the scan silently started matching the wrong files.
    expect(out).toContain("src/domains/identity/tenant-isolation.test.ts");
    expect(out).toContain("src/domains/import/tenant-isolation.test.ts");
    expect(out).toContain("src/lib/jobs/tenant-isolation.test.ts");
    expect(out).toContain("src/domains/import/p3-live.test.ts");
    expect(out).toContain("src/domains/import/import-hardening-live.test.ts");
    expect(out).toContain("src/domains/identity/merge.test.ts");

    // And it must say how to fix it, or it is just noise.
    expect(out).toContain("docs/runbooks/rebuild-release.md");
    expect(out).not.toContain("skipped themselves");
    expect(out).not.toContain("CI runs them for real");
    expect(out).not.toContain("supabase:seed:local:apply");
  });

  test("stays silent when the live stack IS configured", () => {
    const out = runTeardownCapturingStderr({ ...LIVE_ENV, CI: undefined });
    expect(out).toBe("");
  });

  test("reports the same execution boundary in source-only CI", () => {
    const out = runTeardownCapturingStderr({
      NEXT_PUBLIC_SUPABASE_URL: undefined,
      SUPABASE_SERVICE_ROLE_KEY: undefined,
      CI: "1",
    });
    expect(out).toContain("LIVE-DATABASE EXECUTION IS NOT ESTABLISHED");
    expect(out).toContain("outside the selected scope");
  });

  test("never throws when src/ is unreadable from the cwd", () => {
    // A crashing globalSetup teardown would take down an otherwise-green run.
    process.chdir("/");
    expect(() =>
      runTeardownCapturingStderr({
        NEXT_PUBLIC_SUPABASE_URL: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
        CI: undefined,
      }),
    ).not.toThrow();
  });
});
