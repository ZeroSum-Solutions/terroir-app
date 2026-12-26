// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { FullResult, TestCase, TestResult } from "@playwright/test/reporter";
import { afterEach, describe, expect, test, vi } from "vitest";

import NoSkippedTestsReporter from "../../../e2e/no-skips-reporter";
import { BROWSER_SPECS } from "../../../scripts/local/browser-run.mjs";

const repoRoot = path.resolve(__dirname, "../../..");

describe("Playwright safety contract", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  test("candidate config defaults to its guarded app and rejects old external targets", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", undefined);
    const { default: config } = await import("../../../playwright.config");
    expect(config.use?.baseURL).toBe("http://127.0.0.1:3140");
    for (const url of ["http://127.0.0.1:3000", "https://foreign.example", "http://user:secret@127.0.0.1:3140"]) {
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

  test("workers refuse ambient legacy database, provider, proxy and lane fakes variables", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    for (const [key, value] of [["NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:57321"], ["OPENROUTER_API_KEY", "synthetic"], ["SENTRY_DSN", "synthetic"], ["HTTP_PROXY", "http://foreign.invalid"], ["TERROIR_PILOT_FAKES", "on"]]) {
      vi.resetModules();
      vi.stubEnv(key, value);
      await expect(import("../../../playwright.config")).rejects.toThrow(/candidate/i);
      vi.stubEnv(key, undefined);
    }
  });

  test("even an exact candidate override starts its own guarded server", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    vi.stubEnv("PLAYWRIGHT_BASE_URL", "http://127.0.0.1:3140");
    const { default: config } = await import("../../../playwright.config");
    expect(config.webServer).toMatchObject({ port: 3140, reuseExistingServer: false, command: "scripts/local/dev-local.sh" });
  });

  test("runs exactly the specs verify:phase admits, in a browser that reaches only the app", async () => {
    vi.stubEnv("AUTH_E2E_ENABLED", "0");
    const { default: config } = await import("../../../playwright.config");
    expect(config.testDir).toBe("./e2e");
    expect((config.testMatch as string[]).map((name) => `e2e/${name}`).sort()).toEqual([...BROWSER_SPECS].sort());
    expect(config.projects).toBeUndefined();
    // A leftover test.only fails the run instead of dropping the other tests from the report.
    expect(config.forbidOnly).toBe(true);
    expect(config.use?.browserName).toBe("chromium");
    // Everything but the app goes to a proxy port where nothing listens; <-loopback> takes away
    // Chromium's own exception for loopback addresses, so the stack's ports are refused as well.
    expect(config.use?.launchOptions).toEqual({
      args: ["--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>;127.0.0.1:3140"],
    });
  });

  test("the admitted specs address the app by path only: no other host, browser or request client", () => {
    // Requests a spec makes from Node (page.request) do not pass through the browser's proxy flags.
    for (const file of [...BROWSER_SPECS, "e2e/sign-in.ts"]) {
      const code = readFileSync(path.join(repoRoot, file), "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
      expect(code, file).not.toMatch(/https?:\/\/\w|newContext|\.launch\(|chromium|firefox|webkit|baseURL|supabase-js|node:(?!crypto")/);
      expect(code, file).not.toMatch(/\b(?:goto|request\.\w+)\(\s*["'`](?!\/(?!\/))/);
    }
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

  test("every spec under e2e/ is one that can run", () => {
    // A spec nobody admits never runs, so it goes stale unseen. e2e/next-ten has its own runner.
    const specs = readdirSync(path.join(repoRoot, "e2e"), { recursive: true, encoding: "utf8" })
      .map((name) => name.split(path.sep).join("/"))
      .filter((name) => !name.startsWith("next-ten/") && /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(name));

    expect(specs.map((name) => `e2e/${name}`).sort()).toEqual([...BROWSER_SPECS].sort());
  });
});
