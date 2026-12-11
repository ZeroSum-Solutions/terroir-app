import { expect, test, type Page } from "@playwright/test";

import {
  createPilotFixture,
  type PilotActorName,
  type PilotFixture,
} from "../src/test/fixtures/pilot";

test.use({ trace: "off", video: "off", screenshot: "off" });
test.describe.configure({ mode: "serial" });

let fixture: PilotFixture;

async function signIn(
  page: Page,
  actorName: PilotActorName,
  expectedCatalogStatus = 200,
) {
  const actor = fixture.actors[actorName];
  await page.goto("/pilot");
  await page.getByLabel("Work email").fill(actor.email);
  await page.getByLabel("Password", { exact: true }).fill(actor.password);
  const sessionResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/pilot/session" &&
    response.request().method() === "POST"
  );
  const catalogResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/pilot/catalog" &&
    response.request().method() === "GET"
  );
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await sessionResponse).status()).toBe(200);
  expect((await catalogResponse).status()).toBe(expectedCatalogStatus);
}

async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to your venue" }))
    .toBeVisible();
}

test.describe("pilot scoped catalog", () => {
  test.beforeAll(async () => {
    fixture = await createPilotFixture();
    console.log(JSON.stringify({
      event: "pilot-e2e-fixture-retained",
      runId: fixture.runId,
      actorIds: Object.fromEntries(
        Object.entries(fixture.actors).map(([name, actor]) => [name, actor.id]),
      ),
      businessIds: fixture.ids.businesses,
      venueIds: fixture.ids.venues,
      retainedCounts: fixture.retainedCounts,
    }));
  });

  test("desktop password login shows only A1 approved catalog and logs out", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, "a1");

    await expect(page.getByRole("heading", { name: `Q Venue A1 ${fixture.runId}` }))
      .toBeVisible();
    await expect(page.getByText(`Q Business A ${fixture.runId}`)).toBeVisible();
    await expect(page.locator("[data-pilot-catalog-item]")).toHaveCount(5);
    await expect(page.getByText("Vintage not specified · 750 ml")).toBeVisible();
    await expect(page.getByText("Non-vintage · 750 ml")).toBeVisible();
    await expect(page.getByText("2019 · 375 ml")).toBeVisible();
    await expect(page.getByText("2019 · 1500 ml")).toBeVisible();
    await expect(page.getByRole("heading", { name: "No received stock yet" }))
      .toBeVisible();
    await expect(page.getByText(/Receiving isn’t available yet/)).toBeVisible();

    const response = await page.request.get("/api/pilot/catalog");
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body).not.toMatch(/cost_minor|cost_basis|currency|source_ref/);
    await page.screenshot({
      path: "test-results/pilot-o4-desktop.png",
      fullPage: true,
    });
    await signOut(page);
    expect((await page.request.get("/api/pilot/catalog")).status()).toBe(401);
  });

  test("mobile catalog fits the viewport with the same assigned scope", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "a1");
    await expect(page.locator("[data-pilot-catalog-item]")).toHaveCount(5);
    await expect(page.getByText("Vintage not specified · 750 ml")).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(390);
    const controls = page.getByRole("button");
    for (let index = 0; index < await controls.count(); index += 1) {
      const box = await controls.nth(index).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({
      path: "test-results/pilot-o4-mobile.png",
      fullPage: true,
    });
  });

  test("legacy membership and disabled catalog grants render denied", async ({ page }) => {
    for (const actor of ["legacyOnly", "noCatalog"] as const) {
      await page.context().clearCookies();
      await signIn(page, actor, 403);
      await expect(page.getByRole("heading", {
        name: "Pilot access isn’t assigned",
      })).toBeVisible();
    }
  });

  test("revocation applies to the browser's already issued session", async ({ page }) => {
    await signIn(page, "revoked");
    await expect(page.locator("[data-pilot-catalog-item]")).toHaveCount(5);
    await fixture.revoke("revoked");
    await page.reload();
    await expect(page.getByRole("heading", {
      name: "Pilot access isn’t assigned",
    })).toBeVisible();
  });

  test("unavailable response has an honest browser state", async ({ page }) => {
    await page.route("**/api/pilot/catalog", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: "{}" }),
    );
    await page.goto("/pilot");
    await expect(page.getByRole("heading", {
      name: "The pilot is temporarily unavailable",
    })).toBeVisible();
  });

  test("unregistered APIs and methods stay denied before their handlers", async ({ page }) => {
    for (const path of [
      "/api/cellar",
      "/api/search",
      "/api/dev-login",
      "/api/pilot",
      "/api/pilot/session/",
      "/api/pilot/catalog/",
    ]) {
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path)
        .toBe(404);
    }
    expect((await page.request.get("/api/pilot/session")).status()).toBe(404);
    expect((await page.request.post("/api/pilot/catalog")).status()).toBe(404);
    expect((await page.request.put("/api/pilot/session")).status()).toBe(404);
  });
});
