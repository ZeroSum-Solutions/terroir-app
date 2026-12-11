// @vitest-environment node
import { readFileSync } from "node:fs";
import path from "node:path";

import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import { afterEach, describe, expect, test, vi } from "vitest";

import NoSkippedTestsReporter from "../../../e2e/no-skips-reporter";

const repoRoot = path.resolve(__dirname, "../../..");

describe("Playwright safety contract", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  test("candidate config defaults to its guarded app and rejects old external targets", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", undefined);
    const { default: config } = await import("../../../playwright.config");
    expect(config.use?.baseURL).toBe("http://127.0.0.1:3100");
    for (const url of ["http://127.0.0.1:3000", "https://foreign.example", "http://user:secret@127.0.0.1:3100"]) {
      vi.resetModules();
      vi.stubEnv("PLAYWRIGHT_BASE_URL", url);
      await expect(import("../../../playwright.config")).rejects.toThrow(/Candidate Playwright/);
    }
  });

  test("hosted real-auth is disabled and mailbox overrides remain candidate-only", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "1");
    vi.stubEnv("AUTH_E2E_BASE_URL", "http://127.0.0.1:3000");
    await expect(import("../../../playwright.config")).rejects.toThrow(/Candidate Playwright/);
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    for (const key of ["E2E_MAILBOX_URL", "AUTH_E2E_MAILBOX_URL"]) {
      vi.resetModules();
      vi.stubEnv(key, "http://127.0.0.1:57324");
      await expect(import("../../../playwright.config")).rejects.toThrow(/candidate mailbox/);
      vi.stubEnv(key, undefined);
    }
  });

  test("workers refuse ambient legacy database, provider and proxy variables", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    for (const [key, value] of [["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:57321"], ["OPENROUTER_API_KEY", "synthetic"], ["SENTRY_DSN", "synthetic"], ["HTTP_PROXY", "http://foreign.invalid"]]) {
      vi.resetModules();
      vi.stubEnv(key, value);
      await expect(import("../../../playwright.config")).rejects.toThrow(/candidate/i);
      vi.stubEnv(key, undefined);
    }
  });

  test("even an exact candidate override starts its own guarded server", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", "http://127.0.0.1:3100");
    const { default: config } = await import("../../../playwright.config");
    expect(config.webServer).toMatchObject({ port: 3100, reuseExistingServer: false, command: "scripts/local/dev-local.sh" });
  });

  test("starts its own guarded local server", () => {
    const config = readFileSync(path.join(repoRoot, "playwright.config.ts"), "utf8");

    expect(config).toContain('command: "scripts/local/dev-local.sh"');
    expect(config).toContain("reuseExistingServer: false");
    expect(config).toContain("timeout: process.env.CI ? 60_000 : 30_000");
    expect(config).toContain("retries: 0");
    expect(config).not.toContain('command: "pnpm dev"');
  });

  test("the archived legacy CI journey gate rejects skipped tests", () => {
    const workflow = readFileSync(path.join(repoRoot, "scripts/release/inherited-workflows/ci.yml"), "utf8");

    expect(workflow).toContain(
      "FAIL_ON_SKIPPED_TESTS=1 pnpm exec playwright test " +
        "e2e/demo-critical-journeys.test.ts e2e/pour-flow.test.ts",
    );
  });

  test("the reporter preserves a run with no skipped tests", async () => {
    const reporter = new NoSkippedTestsReporter();

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toBeUndefined();
  });

  test("the reporter turns a skipped test into a failed run", async () => {
    const reporter = new NoSkippedTestsReporter();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    reporter.onTestEnd(
      {
        id: "skipped-id",
        titlePath: () => ["critical journeys", "pour"],
      } as TestCase,
      { status: "skipped" } as TestResult,
    );

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toEqual({
      status: "failed",
    });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("1 test(s) were skipped"));
    expect(error).toHaveBeenCalledWith("  - critical journeys › pour");
  });

  test("the reporter uses the final outcome after an earlier skipped attempt", async () => {
    const reporter = new NoSkippedTestsReporter();
    const testCase = {
      id: "serial-retry-id",
      titlePath: () => ["critical journeys", "invite"],
    } as TestCase;
    reporter.onTestEnd(testCase, { status: "skipped" } as TestResult);
    reporter.onTestEnd(testCase, { status: "passed" } as TestResult);

    await expect(reporter.onEnd({ status: "passed" } as FullResult)).resolves.toBeUndefined();
  });
});
