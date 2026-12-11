import { defineConfig } from "@playwright/test";
// Explicit SOURCE entry. Parent replays registered producer authority before
// Playwright; each driver action independently holds its live browser scope.
export default defineConfig({
  testDir: ".", testMatch: /C(?:[1-9]|10)\.spec\.ts$/, fullyParallel: false,
  workers: 1, retries: 0, timeout: 120_000, expect: { timeout: 15_000 },
  metadata: { nextTenDriverVersion: 2 },
  use: { baseURL: "http://127.0.0.1:3130", browserName: "chromium", viewport: { width: 390, height: 844 },
    contextOptions: { reducedMotion: "reduce" }, serviceWorkers: "block", trace: "off", video: "off", screenshot: "off", acceptDownloads: true },
});
