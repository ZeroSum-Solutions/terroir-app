import { expect, test, type Page } from "@playwright/test";
import {
  expectControlsReachable,
  expectTouchTargets,
  measureControlLayout,
} from "./one-row-rule";
import { enterProdShape, leaveProdShape } from "./prodshape";


test.describe("mobile control reachability helper", () => {
  test("wrapped controls remain usable across multiple visual lines", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.setContent(`
      <style>button { min-height: 44px; width: 120px; } .controls { display: flex; flex-wrap: wrap; width: 240px; }</style>
      <div class="controls"><button>First</button><button>Second</button><button>Third</button></div>
    `);
    await expectControlsReachable(page, ".controls", "wrapped fixture");
    expectTouchTargets(await measureControlLayout(page, ".controls"), "wrapped fixture");
  });

  test("native keyboard focus reveals controls in an intentional horizontal scroller", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.setContent(`
      <style>button { flex: 0 0 120px; min-height: 44px; } .controls { display: flex; overflow-x: auto; width: 240px; }</style>
      <div class="controls"><button>First</button><button>Second</button><button>Third</button></div>
    `);
    await expectControlsReachable(page, ".controls", "horizontal fixture");
    await expect(page.getByRole("button", { name: "Third" })).toBeFocused();
    expect(await page.locator(".controls").evaluate((element) => element.scrollLeft)).toBeGreaterThan(0);
  });

  test("accidental clipping still fails the reachability contract", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.setContent(`
      <style>button { width: 500px; min-height: 44px; } .controls { overflow: hidden; width: 240px; }</style>
      <div class="controls"><button>Clipped control</button></div>
    `);
    await expect(expectControlsReachable(page, ".controls", "clipped fixture")).rejects.toThrow();
  });
});

function isLoopbackSupabaseUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const { hostname } = new URL(url);
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}

const PHONE = { width: 390, height: 844 };

const PUBLISHED_LIST_ID = "de100005-0000-4000-8000-000000000001";

async function login(page: Page) {
  const response = await page.request.get("/api/dev-login");
  expect(response.ok(), await response.text()).toBeTruthy();
}

test.describe("@mobile-controls phone controls remain reachable and tappable", () => {
  test.skip(
    !isLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL),
    "Requires a loopback Supabase; .env.local points at production.",
  );
  // Not `serial`: these six surfaces are independent, and a serial describe
  // block skips every test after the first failure — which is precisely the
  // moment you want all six numbers. `workers: 1` already sequences them.
  test.describe.configure({ mode: "default" });

    test("/scans: the status filter remains reachable", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);
    await page.goto("/scans");
    await page.locator("[data-scan-filter-row]").waitFor();

    const fit = await measureControlLayout(page, "[data-scan-filter-row]");
    await expectControlsReachable(page, "[data-scan-filter-row]", "/scans status filter at 390px");
    expectTouchTargets(fit, "/scans status filter at 390px");
  });

    test("/lists: archived and published card actions remain reachable", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);

    const archived = await page.request.patch(`/api/wine-lists/${PUBLISHED_LIST_ID}`, {
      data: { archived: true },
    });
    expect(archived.ok(), await archived.text()).toBeTruthy();
    try {
      await page.goto("/lists?show_archived=1");
      await page.locator("[data-list-card-actions]").first().waitFor();

      // Every card, by id: the footer's control count depends on the list's
      // own published/archived state, and the five-control case is one card.
      const ids = await page.locator("[data-list-card-actions]").evaluateAll(
        (nodes) => nodes.map((node) => node.getAttribute("data-list-card-actions") ?? ""),
      );
      expect(ids.length, "expected at least one list card").toBeGreaterThan(0);
      for (const id of ids) {
        const where = `/lists card footer ${id} at 390px`;
        // Bring each card into view before checking its controls.
        await page.locator(`[data-list-card-actions="${id}"]`).scrollIntoViewIfNeeded();
        const fit = await measureControlLayout(page, `[data-list-card-actions="${id}"]`);
        await expectControlsReachable(page, `[data-list-card-actions="${id}"]`, where);
        expectTouchTargets(fit, where);
      }
      // Preserve action access through the current card menu.
      await page
        .getByRole("button", { name: "More actions for By the Glass" })
        .click();
      const menu = page.getByRole("menu", { name: "More actions for By the Glass" });
      for (const action of ["Clone", "Restore", "Permanently delete"]) {
        await expect(menu.getByRole("menuitem", { name: action })).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    } finally {
      const restored = await page.request.patch(`/api/wine-lists/${PUBLISHED_LIST_ID}`, {
        data: { archived: false },
      });
      expect(restored.ok(), await restored.text()).toBeTruthy();
    }
  });

    test("/insights: Custom date-range controls remain reachable", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);
    await page.goto("/insights");
    await page.locator("[data-date-range-row]").waitFor();

    const presets = await measureControlLayout(page, "[data-date-range-row]");
    await expectControlsReachable(page, "[data-date-range-row]", "/insights date range (presets) at 390px");
    expectTouchTargets(presets, "/insights date range (presets) at 390px");

    await page.getByRole("radio", { name: "Custom" }).click();
    await page.locator("#dr-from").waitFor();

    const custom = await measureControlLayout(page, "[data-date-range-row]");
    await expectControlsReachable(page, "[data-date-range-row]", "/insights date range (Custom open) at 390px");
    expectTouchTargets(custom, "/insights date range (Custom open) at 390px");

    // The custom-range form retains its date inputs and Apply action.
    const panel = await measureControlLayout(page, "[data-date-range-custom]");
    await expectControlsReachable(page, "[data-date-range-custom]", "/insights custom-range form at 390px");
    expect(panel.controls.length, "custom-range panel controls").toBe(3);
    expectTouchTargets(panel, "/insights custom-range panel at 390px");
    await expect(page.getByRole("button", { name: "Apply" })).toBeVisible();
  });

    test("/reconcile-queue: bulk controls remain reachable at the production row count", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);
    await enterProdShape(page);
    try {
      await page.goto("/reconcile-queue");
      await page.locator("[data-bulk-rail]").waitFor({ timeout: 20_000 });
      // The rail is `position: sticky; bottom:` — it only pins once the page is
      // scrolled far enough that it would otherwise be below the fold, and the
      // queue is long. Measure it where a phone actually sees it.
      await page.locator("[data-bulk-rail]").scrollIntoViewIfNeeded();

      const idle = await measureControlLayout(page, "[data-bulk-rail]");
      await expectControlsReachable(page, "[data-bulk-rail]", "/reconcile-queue bulk rail (none selected) at 390px");
      expectTouchTargets(idle, "/reconcile-queue bulk rail (none selected) at 390px");

      // The widest state: every label carries its largest number.
      await page.getByRole("button", { name: /^Select actionable \(\d+\)$/ }).click();
      await expect(page.getByRole("button", { name: "Clear actionable" })).toBeVisible();

      const selected = await measureControlLayout(page, "[data-bulk-rail]");
      await expectControlsReachable(page, "[data-bulk-rail]", "/reconcile-queue bulk rail (all selected) at 390px");
      expectTouchTargets(selected, "/reconcile-queue bulk rail (all selected) at 390px");
    } finally {
      await leaveProdShape(page);
    }
  });

    test("/bins: row controls remain reachable within the scrolling table", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);
    await enterProdShape(page);
    try {
      await page.goto("/bins");
      await page.locator("[data-bin-row]").first().waitFor();
      await page.locator("[data-bin-row]").first().scrollIntoViewIfNeeded();

      const fit = await measureControlLayout(page, "[data-bin-row]");
      await expectControlsReachable(page, "[data-bin-row]", "/bins row controls at 390px");
      expectTouchTargets(fit, "/bins row controls at 390px");
    } finally {
      await leaveProdShape(page);
    }
  });

    test("/lists/[id]/print: controls remain reachable and clear the 44px floor", async ({
    page,
  }) => {
    await login(page);
    await page.setViewportSize(PHONE);
    await page.goto(`/lists/${PUBLISHED_LIST_ID}/print`);
    await page.locator("[data-print-controls]").waitFor();

    const fit = await measureControlLayout(page, "[data-print-controls]");
    await expectControlsReachable(page, "[data-print-controls]", "/lists/[id]/print controls at 390px");
    expectTouchTargets(fit, "/lists/[id]/print controls at 390px");
  });
});
