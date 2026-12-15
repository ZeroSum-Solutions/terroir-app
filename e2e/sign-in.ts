import { expect, test, type Page } from "@playwright/test";

/**
 * Presses Sign in and waits for the session answer. Sign-in allows five attempts
 * a minute per address (src/lib/auth/attempt-rate-limit.ts) and both pilot suites
 * sign in from the same address, so a run of both can meet the limit. Then this
 * waits out the Retry-After the server names, once, and tries again. The limit
 * itself is never changed for tests.
 */
export async function submitSignIn(page: Page): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const session = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/pilot/session" &&
      response.request().method() === "POST");
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const response = await session;
    if (response.status() !== 429 || attempt === 1) {
      expect(response.status()).toBe(200);
      return;
    }
    const waitSeconds = Math.min(Number(response.headers()["retry-after"] ?? "60") || 60, 60) + 1;
    test.info().setTimeout(test.info().timeout + waitSeconds * 1000);
    await page.waitForTimeout(waitSeconds * 1000);
  }
}
