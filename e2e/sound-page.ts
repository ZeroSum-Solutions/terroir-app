import { expect, test, type Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";

/** What every page owes its reader: it opens at its address, names itself, fits the screen and has no serious access fault. */
export async function expectSoundPage(page: Page, path: string, heading: string): Promise<void> {
  // The development server compiles a page when it is first opened, and that can take longer than the page's own checks.
  test.info().setTimeout(test.info().timeout + 20_000);
  for (const [width, height] of [[320, 640], [390, 844], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${path} at ${width} px`).toBeLessThanOrEqual(width);
    await assertNoSeriousA11yViolations(page, `${path} at ${width} px`);
  }
}
