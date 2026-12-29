import type { Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, sheetSays, signIn, signUp } from "./newcomer";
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
const onlyLit = async (page: Page, opening: string) => { await expect(page.locator("[data-lit]")).toHaveCount(1); await expect(page.locator("[data-lit]")).toHaveAttribute("data-opening", opening); };
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a visitor is asked to sign in", async ({ page }) => {
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await expect(page.getByText("Sign in to see where your bottles are.")).toBeVisible();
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
  await expect(page.getByText(`Bottle ID ${target}`, { exact: true })).toBeVisible();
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

/** Each run leaves one invented member with twelve bottles in a rack. */
test("a collector gives twelve bottles a slot, and finds one again after a reload", async ({ openSession }) => {
  test.setTimeout(300_000);
  const page = await openSession(), ada = newcomer("Ada Example");
  await page.setViewportSize({ width: 390, height: 844 });
  await signUp(page, ada);
  await signIn(page, ada);
  const vallee = (await stock(page, [{ wineName: "Colline", vintageYear: 2018, bottles: 11 }, { wineName: "Vallée", vintageYear: 2020, bottles: 1 }])).at(-1)!;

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
  await press(page, /^Put 1 here: .*Vallée/);
  await expect(page.getByText(/ is now in Row 3, column 4\.$/)).toBeVisible();

  // One changes places with another, on the smallest phone too.
  await page.setViewportSize({ width: 320, height: 568 });
  await opening(3, 4);
  await sheetSays(page, "Row 3, column 4");
  await assertNoSeriousA11yViolations(page, "a slot at 320 px");
  await fits(page, 320);
  await press(page, /^Move .*Vallée/);
  await opening(2, 2);
  await expect(page.getByText(/Vallée 2020 is now in Row 2, column 2, and .*Colline 2018 in Row 3, column 4\.$/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole("searchbox", { name: "Find a bottle" }).fill("vallee 2020");
  await expect(page.getByText("1 bottle found.")).toBeVisible();
  await page.getByRole("link", { name: "Kitchen rack: Row 2, column 2", exact: true }).click();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\./)).toBeVisible();
  await onlyLit(page, "2/2");
  await page.reload();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\./)).toBeVisible();
  await onlyLit(page, "2/2");
  const address = new URL(page.url());
  const saved = `${address.pathname}${address.search}`;
  await expectSoundPage(page, saved, "Kitchen rack");

  // The same bottle's history, and what happens to it when it is opened.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/pilot/collection");
  await page.getByRole("link", { name: /^Where it has been, .*Vallée/ }).click();
  await page.waitForURL((url) => url.pathname === "/pilot/bottles" && url.searchParams.get("id") === vallee);
  await expect(page.getByRole("heading", { level: 1, name: "Vallée", exact: true })).toBeVisible();
  await expect(page.getByText("Sealed, 750 ml", { exact: true })).toBeVisible();
  await expect(page.getByText("Kitchen: Kitchen rack, Row 2, column 2", { exact: true })).toBeVisible();
  const lines = page.getByRole("region", { name: "Where it has been" }).getByRole("listitem");
  await expect(lines.filter({ hasText: "Added to your collection" })).toHaveCount(1);
  await expect(lines.filter({ hasText: "Put in Kitchen rack" })).toHaveCount(2);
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
  await expect(lines.filter({ hasText: "The bottle was opened." })).toHaveCount(1);
  await fits(page, 390);
  const history = new URL(page.url());
  await expectSoundPage(page, `${history.pathname}${history.search}`, "Vallée");

  // It has left the rack.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/pilot/storage");
  await page.getByRole("searchbox", { name: "Find a bottle" }).fill("vallee 2020");
  await expect(page.getByText("No sealed bottle in this cellar matches that.")).toBeVisible();
  await expect(page.getByRole("link", { name: /^Kitchen rack: / })).toHaveCount(0);
  await expectSoundPage(page, saved, "Kitchen rack");
  await expect(page.getByText("The bottle you looked for has no slot here.")).toBeVisible();
  await expect(page.locator("[data-lit]")).toHaveCount(0);
});

/** Each run leaves one invented member with eleven bottles in a rack. */
test("a collector gives every bottle a slot from one suggestion, takes it back, and finds it saved after a reload", async ({ openSession }) => {
  test.setTimeout(180_000);
  const page = await openSession(), cleo = newcomer("Cleo Example");
  await page.setViewportSize({ width: 320, height: 568 });
  await signUp(page, cleo);
  await signIn(page, cleo);
  await stock(page, [{ wineName: "Colline", vintageYear: 2018, bottles: 6 }, { wineName: "Vallée", vintageYear: 2020, bottles: 3 }, { wineName: "Sommet", vintageYear: 2021, bottles: 2 }]);
  await page.goto("/pilot/storage");
  await press(page, "Add a rack, fridge or bin");
  await page.getByLabel("Name", { exact: true }).fill("Hall rack");
  await page.getByLabel("Rows", { exact: true }).fill("3");
  await page.getByLabel("Openings in a row", { exact: true }).fill("4");
  await press(page, "Add it");
  await expect(page.getByRole("heading", { level: 1, name: "Hall rack", exact: true })).toBeVisible();

  await press(page, "Suggest places");
  await sheetSays(page, "Suggested places");
  await expect(page.getByText("Nothing is saved until you confirm.", { exact: true })).toBeVisible();
  const lines = await page.getByRole("dialog").getByRole("listitem").allInnerTexts();
  expect(lines).toHaveLength(3);
  const shown = lines.flatMap((line) => line.match(/Row \d, column \d/g) ?? []).sort();
  expect(new Set(shown).size).toBe(11);
  await assertNoSeriousA11yViolations(page, "suggested places at 320 px");
  await fits(page, 320);
  await expect(page.getByText("0 of 12 slots filled", { exact: true })).toHaveCount(1);
  await press(page, "Put 11 bottles there");
  await expect(page.getByText("11 bottles have a slot now.", { exact: true })).toBeVisible();
  await expect(page.getByText("11 of 12 slots filled", { exact: true })).toBeVisible();
  await press(page, "Undo");
  await expect(page.getByText("0 of 12 slots filled", { exact: true })).toBeVisible();

  await press(page, "Suggest places");
  await press(page, "Put 11 bottles there");
  await expect(page.getByText("11 of 12 slots filled", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("11 of 12 slots filled", { exact: true })).toBeVisible();
  // What was saved is what was shown.
  const filled = await page.locator("[data-opening][data-look=full]").evaluateAll((all) => all.map((one) => one.getAttribute("aria-label")!.split(":")[0]));
  expect(filled.sort()).toEqual(shown);
  await expect(page.getByRole("button", { name: "Suggest places", exact: true })).toHaveCount(0);
});
