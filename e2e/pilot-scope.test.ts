import { expect, test, type Page } from "@playwright/test";

import {
  createPilotFreshFixture,
  type PilotFreshActorName,
  type PilotFreshFixture,
} from "../src/test/fixtures/pilot-fresh";

/**
 * Scoped catalog and workspace access in the browser, on the stack
 * `pnpm db:bootstrap` builds from empty.
 *
 * The fixture is `createPilotFreshFixture` (canonical scope grants, one
 * approved product in business A / venue A1), the same one
 * e2e/pilot-receiving.test.ts uses. The pre-0152 `src/test/fixtures/pilot.ts`
 * provisioning path is revoked by 0152 and is not used here.
 *
 * Nothing here commits through `pilot_commit_receipt`, so `afterAll` must
 * answer `removed`: every row and Auth user this run created goes away.
 *
 * Gated like the receiving journey: skipped unless
 * `RUN_PILOT_FRESH_LIVE_TESTS=1`, which `pnpm verify:phase` sets together with
 * the FRESH_CANDIDATE_* values, and the fixture is created behind the same flag
 * so loading the file never opens a socket.
 */

const RUN_LIVE = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";

test.use({ trace: "off", video: "off", screenshot: "off" });

let fixture: PilotFreshFixture | undefined;

function live(): PilotFreshFixture {
  if (!fixture) throw new Error("Pilot fixture was not created.");
  return fixture;
}

async function signIn(page: Page, actorName: PilotFreshActorName): Promise<void> {
  const actor = live().actors[actorName];
  await page.goto("/pilot");
  await page.getByLabel("Email", { exact: true }).fill(actor.email);
  await page.getByLabel("Password", { exact: true }).fill(actor.password);
  const session = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/pilot/session" &&
    response.request().method() === "POST");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  expect((await session).status()).toBe(200);
  // A successful sign-in always routes to onboarding; the checks below read the
  // workspace home, so open it once that navigation has landed.
  await page.waitForURL("**/pilot/start**");
  await page.goto("/pilot");
}

function catalogPath(business: string, venue: string): string {
  return `/api/pilot/catalog?businessId=${business}&venueId=${venue}&limit=50`;
}

const NO_WORKSPACE = "No workspace is assigned";

/** The workspace home names the one assigned venue as its heading. */
async function expectVenue(page: Page, name: string): Promise<void> {
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

test.describe("pilot scoped catalog", () => {
  test.skip(
    !RUN_LIVE,
    "Requires the bootstrapped candidate stack; set RUN_PILOT_FRESH_LIVE_TESTS=1 (pnpm verify:phase does).",
  );
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    if (!RUN_LIVE) return;
    const appApi = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
    if (!/^https?:\/\/(127\.0\.0\.1|localhost):58321(\/|$)/.test(appApi)) {
      throw new Error(
        "RUN_PILOT_FRESH_LIVE_TESTS=1 requires the app under test to point at the bootstrapped stack " +
          "(NEXT_PUBLIC_SUPABASE_URL on 58321); refusing a split target.",
      );
    }
    fixture = await createPilotFreshFixture();
  });

  test.afterAll(async () => {
    if (fixture) {
      const outcome = await fixture.cleanup();
      expect(outcome.kind).toBe("removed");
    }
    fixture = undefined;
  });

  // Sign-in is limited to five attempts a minute per address
  // (src/lib/auth/attempt-rate-limit.ts), so this file signs in exactly five
  // times: a1 covers both viewports in one session.
  test("sign-in shows only the assigned venue and its approved catalog on desktop and mobile, and logs out", async ({ page }) => {
    const { ids, runId } = live();
    await page.setViewportSize({ width: 1440, height: 900 });
    await signIn(page, "a1");

    await expectVenue(page, `Q Fresh Venue A1 ${runId}`);
    await expect(page.getByText(`Q Fresh Venue A2 ${runId}`)).toHaveCount(0);
    await expect(page.getByText(`Q Fresh Venue B1 ${runId}`)).toHaveCount(0);

    const response = await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1));
    expect(response.status()).toBe(200);
    const text = await response.text();
    expect(text).not.toMatch(/cost_minor|cost_basis|currency|source_ref/);
    const body = JSON.parse(text) as { catalog: { approvalId: string; producerName: string; volumeMl: number }[] };
    expect(body.catalog).toEqual([
      expect.objectContaining({ approvalId: ids.catalog.approvalId, producerName: "Foucault", volumeMl: 750 }),
    ]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expectVenue(page, `Q Fresh Venue A1 ${runId}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const controls = page.locator("main").getByRole("button");
    for (let index = 0; index < await controls.count(); index += 1) {
      const box = await controls.nth(index).boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }

    await page.getByRole("button", { name: "Sign out" }).first().click();
    await expect(page.getByRole("heading", { name: "Sign in to Terroir" })).toBeVisible();
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(401);
  });

  test("another venue's catalog is refused across venues and across businesses", async ({ page }) => {
    const { ids } = live();
    // a2 holds a catalog grant in business A, venue A2 only.
    await signIn(page, "a2");
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(403);
    const own = await page.request.get(catalogPath(ids.businesses.a, ids.venues.a2));
    expect(own.status()).toBe(200);
    expect(((await own.json()) as { catalog: unknown[] }).catalog).toEqual([]);

    // b1 owns business B: an owner role elsewhere grants nothing in business A.
    await page.context().clearCookies();
    await signIn(page, "b1");
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(403);
    expect((await page.request.get(catalogPath(ids.businesses.b, ids.venues.a1))).status()).toBe(403);
  });

  test("an account with no grant renders denied", async ({ page }) => {
    await signIn(page, "noGrant");
    await expect(page.getByRole("heading", { name: NO_WORKSPACE })).toBeVisible();
    const { ids } = live();
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(403);
  });

  test("revocation applies to the browser's already issued session", async ({ page }) => {
    const { ids, runId } = live();
    await signIn(page, "revoked");
    await expectVenue(page, `Q Fresh Venue A1 ${runId}`);
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(200);
    await live().revoke("revoked");
    await page.goto("/pilot");
    await expect(page.getByRole("heading", { name: NO_WORKSPACE })).toBeVisible();
    expect((await page.request.get(catalogPath(ids.businesses.a, ids.venues.a1))).status()).toBe(403);
  });

  test("an unavailable workspace response has an honest browser state", async ({ page }) => {
    await page.route("**/api/pilot/workspaces**", (route) =>
      route.fulfill({ status: 503, contentType: "application/json", body: "{}" }));
    await page.goto("/pilot");
    await expect(page.getByRole("heading", { name: "Your workspaces are temporarily unavailable" })).toBeVisible();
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
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
    expect((await page.request.get("/api/pilot/session")).status()).toBe(404);
    expect((await page.request.post("/api/pilot/catalog")).status()).toBe(404);
    expect((await page.request.put("/api/pilot/session")).status()).toBe(404);
  });
});
