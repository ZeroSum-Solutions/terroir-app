import { defineConfig } from "@playwright/test";
// Runtime admission belongs to the owned verifier and browser driver. Loading
// this source config never starts a service or reads private fixture credentials.
if (process.env.PLAYWRIGHT_BASE_URL && process.env.PLAYWRIGHT_BASE_URL !== "http://127.0.0.1:3130") throw new Error("Foreign browser origin refused");
export default defineConfig({
  testDir: ".", testMatch: /C(?:[1-9]|10)\.spec\.ts$/, fullyParallel: false,
  workers: 1, retries: 0, timeout: 120_000, expect: { timeout: 15_000 },
  use: { baseURL: "http://127.0.0.1:3130", browserName: "chromium", viewport: { width: 390, height: 844 },
    contextOptions: { reducedMotion: "reduce" }, serviceWorkers: "block", trace: "off", video: "off", screenshot: "off", acceptDownloads: true },
});
