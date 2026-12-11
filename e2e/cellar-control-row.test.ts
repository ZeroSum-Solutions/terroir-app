import { expect, test, type Page } from "@playwright/test";
import { expectControlsReachable, expectTouchTargets, measureControlLayout } from "./one-row-rule";

/** Control reachability, overflow and action access at desktop and phone widths. */

function isLoopbackSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { hostname } = new URL(url);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

test.describe("@mobile-controls cellar controls stay reachable", () => {
  test.skip(
    !isLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL),
    "Requires a loopback Supabase; .env.local points at production.",
  );
  test.describe.configure({ mode: "serial" });

  async function login(page: Page) {
    const response = await page.request.get("/api/dev-login");
    expect(response.ok(), await response.text()).toBeTruthy();
  }

  test("phone: controls do not force accidental horizontal page overflow", async ({ page }) => {
    await login(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/cellar");
    await page.locator("[data-cellar-control-row]").first().waitFor();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, "horizontal page overflow at 390px").toBeLessThanOrEqual(1);
  });

  for (const [label, width, height] of [
    ["desktop", 1440, 900],
    ["phone", 390, 844],
  ] as const) {
    test(`${label}: controls remain reachable at the top and while scrolled`, async ({ page }) => {
      await login(page);
      await page.setViewportSize({ width, height });
      await page.goto("/cellar");
      await page.locator("[data-cellar-control-row]").first().waitFor();

      const top = await measureControlLayout(page, "[data-cellar-control-row]");
      if (width < 640) expectTouchTargets(top, `/cellar controls at ${width}px`);
      await expectControlsReachable(page, "[data-cellar-control-row]", `/cellar control bar at ${width}px`);

      // And again for the sticky masthead, which is the row in frame for the
      // rest of the page's scroll depth.
      await page.mouse.wheel(0, 2400);
      await page.waitForFunction(
        () => document.querySelector("[data-cellar-masthead]") !== null,
        undefined,
        { timeout: 5_000 },
      );
      const stuck = await measureControlLayout(page, "[data-cellar-control-row]");
      if (width < 640) expectTouchTargets(stuck, `/cellar masthead at ${width}px`);
      await expectControlsReachable(page, "[data-cellar-control-row]", `/cellar sticky masthead at ${width}px`);
    });
  }

  /** Preserve access to actions exposed through the current overflow menu. */
  test("phone: the demoted actions are all reachable from the overflow menu", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/cellar");
    await page.locator("[data-cellar-control-row]").first().waitFor();

    await page.getByRole("button", { name: "More cellar actions" }).click();
    const menu = page.getByRole("menu", { name: "More cellar actions" });
    await expect(menu.getByRole("menuitem", { name: /^Open bottles \d+$/ })).toBeVisible();
    await expect(
      menu.getByRole("menuitem", { name: /^Reconcile \d+ open bottles?$/ }),
    ).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: "Cellar settings" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
  });

  test("desktop: only Cellar settings is demoted; the rest are pills in the row", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/cellar");
    await page.locator("[data-cellar-control-row]").first().waitFor();

    const row = page.locator("[data-cellar-control-row]").first();
    await expect(row.getByRole("link", { name: /^Open bottles \d+$/ })).toBeVisible();
    await expect(
      row.getByRole("button", { name: /^Reconcile \d+ open bottles? →$/ }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More cellar actions" }).click();
    const menu = page.getByRole("menu", { name: "More cellar actions" });
    await expect(menu.getByRole("menuitem", { name: "Cellar settings" })).toBeVisible();
    // The phone-demoted pair is `sm:hidden`, so it is never offered twice in
    // the same frame.
    await expect(menu.getByRole("menuitem", { name: /^Open bottles/ })).toBeHidden();
  });
});
