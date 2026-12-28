import { expect, test, type Page, type Route } from "@playwright/test";
import { submitSignIn } from "./sign-in";
import { CELLAR_HEADINGS, workbook } from "../src/test/fixtures/workbook";

import {
  createPilotFreshFixture,
  type PilotFreshFixture,
} from "../src/test/fixtures/pilot-fresh";

/**
 * The receiving journey, as a browser would walk it.
 *
 * GATED, DELIBERATELY. This suite drives a real sign-in and then commits stock
 * through `public.pilot_commit_receipt`, which needs the 0152/0153 schema, a
 * provisioned approved catalog and a grant that carries `can_receive`. The
 * stack `pnpm db:bootstrap` builds from empty (58321/58322, every migration)
 * has the schema, and the fixture is `createPilotFreshFixture` — never
 * `src/test/fixtures/pilot.ts`, whose pre-0152 `pilot_*` provisioning path
 * 0152 revokes.
 *
 * That fixture supplies both halves: actor `a1` holds a venue grant carrying
 * `can_receive` and no cost rights, and the run provisions exactly one approved
 * product into that venue — the Foucault Clos Rougeard 2019 750 ml bottle the
 * first journey below searches for.
 *
 * THIS SUITE IS NOT FULLY REVERSIBLE, by design. The first journey commits
 * through `pilot_commit_receipt`, and 0153 makes that history permanent:
 * `stock_internal.immutable_history()` (0153:262) refuses every update and
 * delete on the operation, receipt, line, disposition, lot, movement, posting
 * and money tables, for the schema owner as much as for `authenticated`
 * (0153:264-271). Those rows then hold the run's actors, grants, venues,
 * business, tenant, approval and package in place through ON DELETE RESTRICT.
 * So `afterAll`'s cleanup answers `retained`, not `removed`, once the recording
 * journey has run — and the Auth users stay with it, because deleting them
 * would null the retained actors' `auth_user_id`. Reruns remain safe: every
 * identity the fixture mints is per-run. Reclaiming the space means recreating
 * the fresh profile, never disabling a trigger.
 *
 * Everything below is skipped unless `RUN_PILOT_FRESH_LIVE_TESTS=1` is set —
 * the same opt-in `src/test/fixtures/pilot-fresh-live.test.ts` uses, and one
 * `scripts/local/candidate-env.sh` does not forward, so an admitted `--list`
 * never opens a socket. The fixture is created inside `beforeAll` AND behind
 * the same flag: a describe-level skip is Playwright's contract for not
 * running the tests, but this file must also not reach the network merely by
 * being loaded. `afterAll` runs the fixture's own cleanup, so repeated live
 * runs stay idempotent rather than accumulating fresh-profile rows.
 *
 * RUN IT with `pnpm verify:phase e2e/pilot-receiving.test.ts` after `pnpm
 * db:bootstrap`: the app (127.0.0.1:3140) and this fixture both target the one
 * bootstrapped 58321/58322 stack, and verify:phase sets the flag and the
 * FRESH_CANDIDATE_* values from `supabase status`, and fails on any skip.
 *
 * Two of the three cases are served by `page.route` rather than by arranging
 * ledger state: ambiguity needs two approvals sharing a canonical identity and
 * a conflict needs a replayed operation key with a different payload. Both are
 * about what the SCREEN does with the answer, and e2e/pilot-scope.test.ts
 * already fulfils a 503 the same way for the same reason.
 */

const RUN_LIVE = process.env.RUN_PILOT_FRESH_LIVE_TESTS === "1";

test.use({ trace: "off", video: "off", screenshot: "off" });

let fixture: PilotFreshFixture | undefined;
let recordedReceipt = false;

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    approvalId: "30000000-0000-0000-0000-000000000001",
    packageId: "40000000-0000-0000-0000-000000000001",
    producerName: "Foucault",
    wineName: "Clos Rougeard",
    vintageKind: "year",
    vintageYear: 2019,
    packageKind: "bottle",
    volumeMl: 750,
    countryCode: "FR",
    canonicalIdentity: "foucault clos rougeard 2019 750 ml",
    ...overrides,
  };
}

/**
 * Serves a lookup with a chosen result but the server's real scope: the client
 * refuses any answer whose business, venue or actor differs from its session.
 */
async function fulfillLookup(route: Route, result: Record<string, unknown>): Promise<void> {
  const real = await route.fetch();
  const body = (await real.json()) as { scope?: unknown };
  if (!body.scope) throw new Error(`Real lookup returned no scope (HTTP ${real.status()}).`);
  await route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ scope: body.scope, result }),
  });
}

async function signIn(page: Page): Promise<void> {
  if (!fixture) throw new Error("Pilot fixture was not created.");
  const actor = fixture.actors.a1;
  await submitSignIn(page, actor);
  // First sign-in may land on onboarding or the workspace home; both show the
  // workspace navigation with Receive once the session exists.
  await expect(page.getByRole("link", { name: "Receive", exact: true })).toBeVisible();
}

/** The search field. The list of matches carries the same words as its heading, so this asks for the text box. */
function wineField(page: Page) {
  return page.getByRole("textbox", { name: "Which wine arrived?", exact: true });
}

/** Opens the receiving screen with its venue context already resolved. */
async function openReceiving(page: Page): Promise<void> {
  await page.goto("/pilot/receiving");
  await expect(wineField(page)).toBeVisible();
}

/**
 * Fills the accepted count and the invoice number, then the numbers the screen
 * checks before a receipt: all that was ordered arrived, nothing turned away.
 */
async function reviewDelivery(page: Page, packages: string, reference: string): Promise<void> {
  await page.getByLabel("How many bottles you’re accepting", { exact: true }).fill(packages);
  await page.getByLabel("Invoice or delivery note number", { exact: true }).fill(reference);
  await page.getByLabel("Ordered", { exact: true }).fill(packages);
  await page.getByLabel("Arrived", { exact: true }).fill(packages);
  await page.getByLabel("Turned away", { exact: true }).fill("0");
  await page.getByRole("button", { name: "These numbers are right" }).click();
  await expect(page.getByRole("button", { name: "Numbers checked" })).toBeVisible();
}

async function search(page: Page, text: string): Promise<void> {
  await wineField(page).fill(text);
  await page.locator("[data-pilot-receiving-search]").click();
}

test.describe("pilot receiving journey", () => {
  test.skip(
    !RUN_LIVE,
    "Requires an admitted candidate stack with 0152/0153 and a receiving grant; set RUN_PILOT_FRESH_LIVE_TESTS=1.",
  );
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    if (!RUN_LIVE) return;
    // The fixture and the app under test must share one stack: refuse a split
    // target (the app pinned elsewhere than the bootstrapped 58321 API).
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
    // `retained` is the expected answer after the recording journey; the
    // fixture reports which ledger tables kept rows rather than throwing.
    if (fixture) {
      const outcome = await fixture.cleanup();
      if (recordedReceipt) {
        // The recording journey committed immutable ledger history (0153
        // immutable_history trigger); cleanup must say so, with counts.
        expect(outcome.kind).toBe("retained");
        if (outcome.kind === "retained") {
          expect(outcome.detail).toMatch(/receipts=[1-9]/);
          console.warn(`[pilot-receiving] ${outcome.detail}`);
        }
      } else {
        expect(outcome.kind).toBe("removed");
      }
    }
    fixture = undefined;
  });

  test("an operator searches, reviews the quantity and records a receipt", async ({ page }) => {
    recordedReceipt = true;
    await signIn(page);
    await openReceiving(page);
    await search(page, "Foucault Clos Rougeard 2019 750ml");

    await expect(page.getByRole("heading", { name: "Check and save" })).toBeVisible();
    await reviewDelivery(page, "6", "INV-42");
    await page.locator("[data-pilot-receiving-confirm]").click();

    const recorded = page.locator("[data-pilot-receiving-recorded]");
    await expect(recorded).toBeVisible();
    await expect(recorded).toContainText("Saved to stock");
    await expect(recorded).toContainText("6 × 750 ml");
    // The attempt is closed: there is nothing left to confirm twice.
    await expect(page.locator("[data-pilot-receiving-confirm]")).toHaveCount(0);
    // Everything this click wrote is now permanent on the fresh profile — see
    // the immutability note in the header. `afterAll` reports it, not undoes it.
  });

  test("an owner drops a spreadsheet, checks it and saves the cellar; the same file again adds nothing", async ({ page }) => {
    recordedReceipt = true;
    if (!fixture) throw new Error("Pilot fixture was not created.");
    await submitSignIn(page, fixture.actors.noGrant);
    await page.waitForURL("**/pilot/**");
    const made = await page.request.post("/api/pilot/setup", { headers: { origin: new URL(page.url()).origin }, data: { requestKey: crypto.randomUUID(), businessName: `Q Import House ${fixture.runId}`, venueName: "Cellar room", places: [] } });
    expect(made.status()).toBe(200);
    const { businessId, venueId } = await made.json() as { businessId: string; venueId: string };
    const places = ["Chablis", "Pommard", "Volnay", "Meursault"];
    const sheet = Buffer.from(workbook([CELLAR_HEADINGS, ...Array.from({ length: 250 }, (_, index) => [2000 + index % 20, null, `Domaine Exemplier ${places[index % 4]} Lot ${index}`, 6, 10.5, 63])]));
    const save = async () => {
      await expect(page.getByRole("heading", { name: "Check before saving" })).toBeVisible();
      await expect(page.getByText("USD 15,750.00")).toBeVisible();
      await page.getByRole("button", { name: "Save 250 wines" }).click();
      await expect(page.getByRole("progressbar", { name: "Wines saved" })).toBeInViewport();
      const saved = page.getByText("250 wines and 1,500 bottles saved for Cellar room.");
      await expect(saved).toBeVisible({ timeout: 30_000 });
      await expect(saved).toBeInViewport();
    };
    const inStock = async () => {
      const read = await page.request.get(`/api/pilot/stock?businessId=${businessId}&venueId=${venueId}`);
      expect(read.status()).toBe(200);
      const { lots } = await read.json() as { lots: unknown[] };
      expect(lots).toHaveLength(250);
      return JSON.stringify(lots);
    };

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/pilot/setup?businessId=${businessId}&venueId=${venueId}`);
    await expect(page.getByRole("heading", { name: "Bring in a spreadsheet" })).toBeVisible();
    // Dropped on the page's own background: nobody has to hit the box.
    const dropped = await page.evaluateHandle((bytes) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(bytes), (letter) => letter.charCodeAt(0))], "Cellar list.xlsx"));
      return data;
    }, sheet.toString("base64"));
    await page.dispatchEvent("body", "drop", { dataTransfer: dropped });
    await page.getByLabel("Currency of the costs").selectOption("USD");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await save();
    await expect(page.getByText("250 wines are on the list for Cellar room.")).toBeVisible();
    const stock = await inStock();

    // The same file under another name, with no currency to choose: the venue's costs already have one.
    await page.getByLabel("Spreadsheet of your cellar").setInputFiles({ name: "Cellar list (1).xlsx", mimeType: "application/octet-stream", buffer: sheet });
    await expect(page.getByText("Cellar room already has 250 wines.")).toBeVisible();
    await save();
    expect(await inStock()).toBe(stock);
  });

  test("an ambiguous identity offers no way to confirm", async ({ page }) => {
    await signIn(page);
    await page.route("**/api/pilot/receiving/lookup**", (route) => fulfillLookup(route, {
      kind: "ambiguous",
      confirmable: false,
      reason: "no_exact_identity",
      candidates: [candidate(), candidate({
        approvalId: "30000000-0000-0000-0000-000000000002", volumeMl: 1500,
      })],
    }));

    await openReceiving(page);
    await search(page, "foucault");

    await expect(page.locator("[data-pilot-receiving-candidate]")).toHaveCount(2);
    await expect(page.getByRole("heading", { name: "Which wine arrived?" })).toBeVisible();
    await expect(page.getByText("2 wines match. Choose the one that arrived, or narrow the search.")).toBeVisible();
    await expect(page.locator("[data-pilot-receiving-confirm]")).toHaveCount(0);
    await expect(page.locator("[data-pilot-receiving-recorded]")).toHaveCount(0);
  });

  test("a replayed key with different details is shown as a conflict", async ({ page }) => {
    await signIn(page);
    await page.route("**/api/pilot/receiving/lookup**", (route) => fulfillLookup(route, {
      kind: "exact", confirmable: true, candidate: candidate(),
    }));
    await page.route("**/api/pilot/receiving?**", (route) => route.fulfill({
      status: 409,
      contentType: "application/json",
      body: JSON.stringify({
        code: "stock_operation_conflict",
        message: "This request was already submitted with different details.",
      }),
    }));

    await openReceiving(page);
    await search(page, "foucault clos rougeard 2019 750 ml");
    await reviewDelivery(page, "6", "INV-42");
    await page.locator("[data-pilot-receiving-confirm]").click();

    await expect(page.locator("[data-pilot-receiving-notice]"))
      .toHaveText("This request was already submitted with different details.");
    await expect(page.locator("[data-pilot-receiving-recorded]")).toHaveCount(0);
    // The receipt that was sent stays locked, and can only be sent again as it
    // was, under the same idempotency key.
    await expect(page.locator("[data-pilot-receiving-confirm]")).toHaveText("Retry saved receipt");
  });
});
