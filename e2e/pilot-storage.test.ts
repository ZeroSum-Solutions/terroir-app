import type { Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, sheetSays, signIn, signUp } from "./newcomer";
import { expectSoundPage } from "./sound-page";
// This `test` keeps no recordings: the journey types passwords.
import { expect, test } from "./two-people";

/** The Storage lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-storage.test.ts` runs it. */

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
/** Twelve bottles of two wines, in one place. The first wine records the consent that a place needs. */
async function stock(page: Page): Promise<void> {
  const wine = async (wineName: string, vintageYear: number) => (await collect(page, { kind: "identity", producerName: "Domaine Exemple", wineName, vintageKind: "year", vintageYear, volumeMl: 750, rights: "owner-created", ...SAID })).packageId;
  const colline = await wine("Colline", 2018), vallee = await wine("Vallée", 2020);
  const { locationId } = await collect(page, { kind: "location", name: "Kitchen", parentLocationId: null, locationKind: "personal_cellar" });
  await collect(page, { kind: "add", packageId: colline, packageCount: 11, locationId, ...SAID });
  await collect(page, { kind: "add", packageId: vallee, packageCount: 1, locationId, ...SAID });
}

/** Nothing on the page takes a press for a moment after what is around it changed. */
async function press(page: Page, name: string | RegExp): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  await button.click();
}
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a visitor is asked to sign in", async ({ page }) => {
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await expect(page.getByText("Sign in to see where your bottles are.")).toBeVisible();
  await expectSoundPage(page, "/pilot/storage/unit?id=unit-1", "Storage unit");
});

/** Each run leaves one invented member with twelve bottles in a rack. */
test("a collector gives twelve bottles a slot, and finds one again after a reload", async ({ openSession }) => {
  test.setTimeout(300_000);
  const page = await openSession(), ada = newcomer("Ada Example");
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, ada);
  await signIn(page, ada);
  await stock(page);

  await page.goto("/pilot/storage");
  await expect(page.getByText("Nothing here yet.")).toBeVisible();
  await press(page, "Add a rack, fridge or bin");
  await page.getByLabel("Name", { exact: true }).fill("Kitchen rack");
  await page.getByLabel("Rows", { exact: true }).fill("3");
  await page.getByLabel("Openings in a row", { exact: true }).fill("4");
  await expect(page.getByText("That makes 12 slots.")).toBeVisible();
  await press(page, "Add it");
  await expect(page.getByRole("heading", { level: 1, name: "Kitchen rack", exact: true })).toBeVisible();

  // Eleven of one wine go in at once, and the last slot is for the other.
  const opening = (row: number, column: number) => press(page, new RegExp(`^Row ${row}, column ${column}: `));
  await opening(1, 1);
  await sheetSays(page, "Row 1, column 1");
  await page.getByLabel("How many", { exact: true }).fill("11");
  await press(page, /^Put 11 here: .*Colline/);
  await expect(page.getByText(/^11 bottles of .* have a slot now, from Row 1, column 1 to Row 3, column 3\.$/)).toBeVisible();
  await opening(3, 4);
  await sheetSays(page, "Row 3, column 4");
  await press(page, /^Put one here: .*Vallée/);
  await expect(page.getByText(/ is now in Row 3, column 4\.$/)).toBeVisible();

  // One changes places with another, on the smallest phone too.
  await page.setViewportSize({ width: 320, height: 568 });
  await opening(3, 4);
  await sheetSays(page, "Row 3, column 4");
  await assertNoSeriousA11yViolations(page, "a slot at 320 px");
  await fits(page, 320);
  await press(page, /^Move .*Vallée/);
  await opening(2, 2);
  await expect(page.getByText(/ changed places\.$/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("searchbox", { name: "Find a bottle" }).fill("vallee 2020");
  await expect(page.getByText("1 bottle found.")).toBeVisible();
  await page.getByRole("link", { name: "Kitchen rack: Row 2, column 2", exact: true }).click();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\.$/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\.$/)).toBeVisible();
  const address = new URL(page.url());
  await expectSoundPage(page, `${address.pathname}${address.search}`, "Kitchen rack");
});
