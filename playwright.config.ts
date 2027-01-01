import { defineConfig } from "@playwright/test";
import { execFileSync } from "node:child_process";

const CANDIDATE = {
  api: "http://127.0.0.1:58321",
  app: "http://127.0.0.1:3140",
  mailbox: "http://127.0.0.1:58324",
} as const;

function runCandidateGuard(mode: "config" | "clean" | "api"): void {
  try {
    execFileSync(
      process.execPath,
      ["scripts/local/candidate-target.mjs", mode],
      { env: process.env, stdio: "ignore", timeout: 30_000, killSignal: "SIGKILL" },
    );
  } catch {
    throw new Error(`Candidate Playwright ${mode} guard failed.`);
  }
}

runCandidateGuard("config");
runCandidateGuard("clean");

const realAuthE2e = process.env.AUTH_E2E_ENABLED === "1";
if (realAuthE2e) throw new Error("Candidate Playwright: hosted real-auth mode is not admitted.");
if (process.env.NEXT_PUBLIC_SUPABASE_URL) runCandidateGuard("api");
if (process.env.SUPABASE_SERVICE_ROLE_KEY && !process.env.NEXT_PUBLIC_SUPABASE_URL) {
  throw new Error("Candidate Playwright requires a verified API target with any service-role key.");
}
for (const [key, value] of Object.entries(process.env)) {
  if (value && (/_API_KEY$|_DSN$|^SENTRY_AUTH_TOKEN$/i.test(key) || /^(https?|all)_proxy$/i.test(key))) {
    throw new Error("Candidate Playwright requires candidate-env.sh; provider/proxy variables are forbidden.");
  }
}
if (process.env.TERROIR_PILOT_FAKES) throw new Error("Candidate Playwright proves the real routes; lane fakes are refused.");
// Overrides are checked, but never authorize reusing an unknown server.
const externalBaseURL = process.env.PLAYWRIGHT_BASE_URL;
const failOnSkippedTests = process.env.FAIL_ON_SKIPPED_TESTS === "1";
const baseURL = realAuthE2e
  ? process.env.AUTH_E2E_BASE_URL
  : (externalBaseURL ?? CANDIDATE.app);

if (baseURL !== CANDIDATE.app) {
  throw new Error("Candidate Playwright requires http://127.0.0.1:3140; hosted and legacy targets are disabled.");
}
for (const key of ["E2E_MAILBOX_URL", "AUTH_E2E_MAILBOX_URL"]) {
  if (process.env[key] && process.env[key] !== CANDIDATE.mailbox) {
    throw new Error("Candidate Playwright requires the candidate mailbox on 58324.");
  }
}

export default defineConfig({
  build: {
    external: ["**/scripts/local/candidate-target.mjs"],
  },
  testDir: "./e2e",
  testMatch: [
    "pilot-scope.test.ts", "pilot-receiving.test.ts", "pilot-proposal-receiving.test.ts",
    "pilot-people.test.ts", "pilot-safety.test.ts", "pilot-wines.test.ts", "pilot-storage.test.ts", "pilot-inbox.test.ts", "pilot-clubs.test.ts", "pilot-market.test.ts", "pilot-feed.test.ts", "pilot-producers.test.ts", "pilot-readers.test.ts", "pilot-learn.test.ts",
  ],
  // A leftover test.only would run one test and leave the others out of the report.
  forbidOnly: true,
  reporter: failOnSkippedTests
    ? [["list"], ["./e2e/no-skips-reporter.ts"]]
    : undefined,
  // Turbopack compiles routes on first navigation in CI. Give that first
  // deterministic pass headroom instead of masking cold-start timeouts with
  // retries; local runs keep the faster feedback budget.
  timeout: process.env.CI ? 60_000 : 30_000,
  // Suites share one dev-login identity and one database: parallel workers
  // invalidate each other's magic-link tokens and race config mutations.
  workers: 1,
  retries: 0,
  use: {
    baseURL,
    // The browser reaches the candidate app and nothing else: every other address,
    // loopback included, goes to a proxy port where nothing listens and fails. These
    // are browser flags, so requests a spec makes from Node (page.request, the
    // fixture) do not pass through them; the contract test covers those.
    browserName: "chromium",
    launchOptions: {
      args: ["--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=<-loopback>;127.0.0.1:3140"],
    },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: {
        command: "scripts/local/dev-local.sh",
        port: 3140,
        reuseExistingServer: false,
  },
});
