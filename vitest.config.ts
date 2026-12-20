import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import path from "path";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // Vite's dev-server file-serving allowlist, kept at this project's root.
  // The golden-vector contract test (src/domains/identity/normalize.unit.test.ts)
  // dynamically imports the partner-cellar fixture generator, which now lives
  // in this repository (scripts/fixtures/generate-partner-cellar.mjs), so no
  // test needs a file outside the root. Test/dev tooling only; never shipped.
  server: {
    fs: {
      allow: [path.resolve(__dirname)],
    },
  },
  test: {
    environment: "happy-dom",
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    setupFiles: ["./vitest.setup.ts"],
    // Reports absent live-DB configuration after local and source-only CI runs.
    // Inventories known suites without claiming they were selected or executed.
    // See vitest.global-setup.ts for the separate live-evidence boundary.
    globalSetup: ["./vitest.global-setup.ts"],
    // Forks, not threads (integration critic finding): vi.stubEnv mutates
    // process.env, which threads SHARE across concurrently-running files —
    // proxy.test.ts stubbing NEXT_PUBLIC_SUPABASE_URL to "" could race the
    // live-DB suites' module-level hasLiveDb read and silently skip the
    // MANDATORY cross-tenant/merge/chunked-import tests while the run
    // still reported green. Forked child processes each own their env.
    pool: "forks",
    // Half the cores, not one fork per core. Local agents run several suites at
    // once; on 2026-12-19 four full runs forked ~64 workers on a 16-core Mac and
    // drove the load to 204. CI passes --maxWorkers=2 on the command line, which
    // wins over this.
    maxWorkers: "50%",
    // Node 25+ exposes Web Storage globally, shadowing Happy DOM's storage.
    // Older supported Node releases do not recognize the disabling flag.
    execArgv: process.allowedNodeEnvironmentFlags.has(
      "--no-experimental-webstorage",
    )
      ? ["--no-experimental-webstorage"]
      : [],
    // Headroom for the live-database suites, not permission to be slow.
    // CI never runs them (scripts/ci/live-db-suites.txt excludes them), and
    // verify:phase runs *-live.test.ts files one at a time, but a plain
    // `vitest run` against the local stack still runs several live files in
    // parallel on one Supabase stack, where vitest's 5s default flaked.
    // Individual tests finish in well under a second on an idle stack.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Coverage is opt-in (only computed when `vitest run --coverage` is
    // invoked, e.g. via `pnpm coverage`) so it doesn't slow down the
    // default `pnpm test`/CI test step. Scoped to the modules this loop
    // added mutation-proven characterization tests for — the largest
    // previously-untested logic in the repo — rather than the whole repo,
    // so the gate stays meaningful (green today) instead of either being
    // repo-wide-red or a no-op 0% floor.
    coverage: {
      provider: "v8",
      include: [
        "src/lib/reconcile-ledger/**",
        "src/domains/cellar/**",
        "src/domains/pours/**",
      ],
      exclude: ["**/*.test.ts", "**/*.test.tsx"],
      reporter: ["text", "text-summary"],
      // Set at/just below what the suite actually achieves today (see
      // docs/plans/*-untested-mutation-logic.md), so this gate is a real
      // floor, not a target the repo already fails or a no-op ceiling.
      thresholds: {
        "src/lib/reconcile-ledger/**": {
          statements: 94,
          branches: 84,
          functions: 100,
          lines: 98,
        },
        "src/domains/cellar/**": {
          statements: 100,
          branches: 90,
          functions: 100,
          lines: 100,
        },
        "src/domains/pours/**": {
          statements: 100,
          branches: 95,
          functions: 100,
          lines: 100,
        },
      },
    },
  },
});
