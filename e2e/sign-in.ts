import { expect, test, type Page } from "@playwright/test";

export type SignInActor = { email: string; password: string };

/**
 * Opens /pilot, fills the form and signs in, waiting for the session answer.
 * Sign-in allows five attempts a minute per address (src/lib/auth/attempt-rate-limit.ts)
 * and both pilot suites sign in from the same address, so a run of both can meet the
 * limit. A 429 replaces the form with "unavailable", so this waits out the Retry-After
 * the server names, once, then reopens the page, refills the form and tries again.
 * The limit itself is never changed for tests.
 */
export async function submitSignIn(page: Page, actor: SignInActor): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await page.goto("/pilot");
    await page.getByLabel("Email", { exact: true }).fill(actor.email);
    // Playwright's own message holds what was typed.
    await page.getByLabel("Password", { exact: true }).fill(actor.password).catch(() => { throw new Error("The password field on /pilot could not be filled."); });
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
