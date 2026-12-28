import type { Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, signIn, signUp } from "./newcomer";
import { expectSoundPage } from "./sound-page";
// This `test` keeps no recordings: the journey types passwords.
import { expect, test } from "./two-people";

/** The Storage lane's journeys, and those of one bottle. `pnpm verify:phase e2e/pilot-storage.test.ts` runs them. */

/** Sends one command to the member's own collection, which joining gave them. */
async function collect(page: Page, command: object): Promise<Record<string, unknown>> {
  const { actorUserId, scope } = await (await page.request.get("/api/pilot/collection?view=recovery-access")).json() as { actorUserId: string; scope: object };
  const sent = await page.request.post("/api/pilot/collection", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, actorUserId, scope, operationKey: crypto.randomUUID(), command: { version: 1, ...command },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { receipt: Record<string, unknown> }).receipt;
}
const SAID = { sourceRef: "Read off the label", consent: true, consentVersion: "collection-v1" };
/** Bottles of invented wines, in one place, and their ids in that order. The first wine records the consent that a place needs. */
async function stock(page: Page, wines: readonly { wineName: string; vintageYear: number; bottles: number }[]): Promise<string[]> {
  const packages: unknown[] = [];
  for (const { wineName, vintageYear } of wines) {
    packages.push((await collect(page, { kind: "identity", producerName: "Domaine Exemple", wineName, vintageKind: "year", vintageYear, volumeMl: 750, rights: "owner-created", ...SAID })).packageId);
  }
  const { locationId } = await collect(page, { kind: "location", name: "Kitchen", parentLocationId: null, locationKind: "personal_cellar" });
  const ids: string[] = [];
  for (const [index, { bottles }] of wines.entries()) {
    ids.push(...(await collect(page, { kind: "add", packageId: packages[index], packageCount: bottles, locationId, ...SAID })).bottleIds as string[]);
  }
  return ids;
}

/** Nothing on the page takes a press for a moment after what is around it changed. */
async function press(page: Page, name: string | RegExp): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  await button.click();
}

test("a visitor can open storage and one unit", async ({ page }) => {
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await expectSoundPage(page, "/pilot/storage/unit?id=unit-1", "Storage unit");
});

/** Each run leaves one invented member with two bottles of one wine, one of them open. */
test("a collector opens a bottle, pours from it, and finds that in its history after a reload", async ({ openSession }) => {
  test.setTimeout(180_000);
  const page = await openSession(), bea = newcomer("Bea Example");
  await page.setViewportSize({ width: 320, height: 568 });
  await signUp(page, bea);
  await signIn(page, bea);
  const added = await stock(page, [{ wineName: "Vallée", vintageYear: 2020, bottles: 2 }]);

  await page.goto("/pilot/collection");
  const links = page.getByRole("link", { name: /^Where it has been, .*Vallée/ });
  await expect(links).toHaveCount(2);
  const [target, other] = added;
  /** The link in the row of one bottle, which says how its id ends. */
  const linkOf = (id: string) => page.getByRole("link", { name: new RegExp(`^Where it has been, .*Vallée.*…${id.slice(-8)}$`) });
  const box = await linkOf(target).boundingBox();
  expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await linkOf(target).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL((url) => url.pathname === "/pilot/bottles" && url.searchParams.get("id") === target);
  await expect(page.getByRole("heading", { level: 1, name: "Vallée", exact: true })).toBeVisible();
  await expect(page.getByText("Sealed, 750 ml", { exact: true })).toBeVisible();
  await expect(page.getByText(`Bottle ID …${target.slice(-8)}`, { exact: true })).toBeVisible();
  const lines = page.getByRole("region", { name: "Where it has been" }).getByRole("listitem");
  await expect(lines.filter({ hasText: "Added to your collection" })).toHaveCount(1);
  await press(page, "Open it");
  await expect(page.getByRole("heading", { level: 2, name: "Open this bottle", exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(page, "opening a bottle");
  await press(page, "Open it");
  await expect(page.getByText("Opened.", { exact: true })).toBeVisible();
  await press(page, "Pour or throw away");
  await page.getByLabel("What happened to the wine").selectOption({ label: "It was poured" });
  await page.getByLabel(/^How much, in ml\./).fill("150");
  await press(page, "Save");
  await expect(page.getByText("Open, 600 of 750 ml left", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText("Open, 600 of 750 ml left", { exact: true })).toBeVisible();
  await expect(lines.filter({ hasText: "Poured 150 ml" })).toHaveCount(1);
  await expect(lines.getByRole("heading", { name: "Opened", exact: true })).toHaveCount(1);
  const history = new URL(page.url());
  await expectSoundPage(page, `${history.pathname}${history.search}`, "Vallée");

  // The other bottle of the same wine is as it was, and the way back is to the same collection.
  await page.getByRole("link", { name: "Back to your collection", exact: true }).click();
  await page.waitForURL((url) => url.pathname === "/pilot/collection" && url.searchParams.get("tenantId") === history.searchParams.get("tenantId"));
  await expect(links).toHaveCount(2);
  await linkOf(other).click();
  await page.waitForURL((url) => url.pathname === "/pilot/bottles" && url.searchParams.get("id") === other);
  await expect(page.getByText("Sealed, 750 ml", { exact: true })).toBeVisible();
});
