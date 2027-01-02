import type { Download, Page } from "@playwright/test";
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
/** One slot is lit, in the grid and on the photo. */
async function onlyLit(page: Page, opening: string): Promise<void> {
  await expect(page.locator("[data-lit]")).toHaveCount(2);
  await expect(page.locator("[data-opening][data-lit]")).toHaveAttribute("data-opening", opening);
  await expect(page.locator("[data-spot][data-lit]")).toHaveAttribute("data-spot", opening);
}
/** The lines of a saved table, each with its cells by the name of their column. Every cell is in quotes, and none here has a quote or a line break in it. */
async function readTable(file: Download): Promise<Record<string, string>[]> {
  const parts: Uint8Array[] = [];
  for await (const part of await file.createReadStream()) parts.push(part as Uint8Array);
  const [names, ...lines] = Buffer.concat(parts).toString("utf8").replace("\uFEFF", "").trim().split("\r\n").map((line) => line.slice(1, -1).split('","'));
  return lines.map((cells) => Object.fromEntries(cells.map((cell, index) => [names[index], cell])));
}
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

/** Where the corners of the invented rack are on its photo, as shares of the width and the height: it was taken from one side. */
const CORNERS = [["Top left", 0.2, 0.22], ["Top right", 0.78, 0.12], ["Bottom right", 0.84, 0.88], ["Bottom left", 0.14, 0.74]] as const;
/** An invented photo of a rack, drawn by the browser. */
async function rackPhoto(page: Page): Promise<Buffer> {
  const drawn = await page.evaluate((corners) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 800 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#cfc6b8";
    context.fillRect(0, 0, 600, 800);
    context.fillStyle = "#5b3a24";
    context.beginPath();
    for (const [, x, y] of corners) context.lineTo(x * 600, y * 800);
    context.fill();
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, CORNERS);
  return Buffer.from(drawn, "base64");
}
/** The photo of the rack in the middle of the screen, clear of the menu at the bottom. */
async function photoBox(page: Page) {
  const photo = page.getByRole("img", { name: "The rack in the kitchen" });
  await photo.evaluate((image) => image.scrollIntoView({ block: "center" }));
  return (await photo.boundingBox())!;
}
/** Drags each corner to where the rack ends in the photo. */
async function fitToPhoto(page: Page): Promise<void> {
  await press(page, "Fit the slots to the photo");
  for (const [name, x, y] of CORNERS) {
    const photo = await photoBox(page);
    const corner = (await page.getByRole("button", { name: `${name} corner`, exact: true }).boundingBox())!;
    await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
    await page.mouse.down();
    await page.mouse.move(photo.x + photo.width * x, photo.y + photo.height * y, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByText(new RegExp(`^${name} corner: [\\d.]+% across and [\\d.]+% down\\.$`))).toBeVisible();
  }
}
/** The ring of a slot lies on the rack in the photo, at these shares of its width and height. They are worked out from `CORNERS`, for three rows of four. */
async function liesAt(page: Page, slot: string, x: number, y: number): Promise<void> {
  const photo = (await page.getByRole("img", { name: "The rack in the kitchen" }).boundingBox())!;
  const ring = (await page.locator(`[data-spot="${slot}"]`).boundingBox())!;
  const off = [(ring.x + ring.width / 2 - photo.x) / photo.width - x, (ring.y + ring.height / 2 - photo.y) / photo.height - y];
  expect(Math.max(...off.map(Math.abs)), `The ring of ${slot} is off by ${off}`).toBeLessThan(0.01);
}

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

/** Each run leaves two invented members, and the first has a rack, a finished bottle and a sealed one of the same wine. */
test("a collector reads where one bottle has been, in order and with the source of each line, and takes a copy", async ({ openSession }) => {
  test.setTimeout(300_000);
  const page = await openSession(), other = await openSession(), dina = newcomer("Dina Example"), eli = newcomer("Eli Example");
  for (const [one, person] of [[page, dina], [other, eli]] as const) {
    one.setDefaultTimeout(30_000);
    await one.setViewportSize({ width: 390, height: 844 });
    await signUp(one, person);
    await signIn(one, person);
  }
  const began = new Date().toISOString();
  const [target, twin] = await stock(page, [{ wineName: "Vallée", vintageYear: 2020, bottles: 2 }]);
  await collect(page, { kind: "location", name: "Hall", parentLocationId: null, locationKind: "personal_cellar" });
  /** What a reader sees of each line, from the top of the page down: its title and where it comes from. */
  const told = () => page.locator("[data-entry]").evaluateAll((all) => all.toSorted((one, next) => one.getBoundingClientRect().top - next.getBoundingClientRect().top)
    .map((line) => ["h3", "[data-source]"].map((part) => {
      const words = line.querySelector<HTMLElement>(part);
      return words?.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? words.innerText : null;
    })));

  // Moved from the collection's page.
  await page.goto("/pilot/collection");
  await press(page, new RegExp(`^Move or add a photo, .*Vallée.*…${target.slice(-8)}$`));
  await page.getByLabel("Move this sealed bottle to").selectOption({ label: "Hall" });
  await press(page, "Record the move");
  await expect(page.getByText("Recorded in your collection.", { exact: true })).toBeVisible();

  // Placed on the storage page.
  await page.goto("/pilot/storage");
  await press(page, "Add a rack, fridge or bin");
  await page.getByLabel("Name", { exact: true }).fill("Hall rack");
  await page.getByLabel("Where it stands").selectOption({ label: "Hall" });
  await page.getByLabel("Rows", { exact: true }).fill("2");
  await page.getByLabel("Openings in a row", { exact: true }).fill("2");
  await press(page, "Add it");
  await expect(page.getByRole("heading", { level: 1, name: "Hall rack", exact: true })).toBeVisible();
  await press(page, /^Row 1, column 2: /);
  await sheetSays(page, "Row 1, column 2");
  await press(page, /^Put 1 here: .*Vallée/);
  await expect(page.getByText(/ is now in Row 1, column 2\.$/)).toBeVisible();

  // Opened and finished on its own page, where its owner also says how they got it.
  await page.goto(`/pilot/bottles?id=${target}`);
  await expect(page.getByText("Hall: Hall rack, Row 1, column 2", { exact: true })).toBeVisible();
  await press(page, "Open it");
  await expect(page.getByRole("heading", { level: 2, name: "Open this bottle", exact: true })).toBeVisible();
  await press(page, "Open it");
  await expect(page.getByText("Opened.", { exact: true })).toBeVisible();
  await press(page, "Finish it");
  await page.getByLabel("What happened to the last 750 ml").selectOption({ label: "It was poured" });
  await press(page, "Finish it");
  await expect(page.getByText("Finished.", { exact: true })).toBeVisible();
  await press(page, "Add what you know");
  const choose = (name: string, label: string) => page.getByRole("combobox", { name, exact: true }).selectOption({ label });
  await choose("What happened", "Bought");
  await page.getByRole("textbox", { name: "Year", exact: true }).fill("2021");
  await page.getByRole("textbox", { name: /^In your words/ }).fill("At an auction, in a box of six");
  await choose("How you know", "I was there");
  await choose("How sure you are", "Sure");
  await press(page, "Save");
  await expect(page.getByText("Saved as your own words.", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText("Finished, 750 ml", { exact: true })).toBeVisible();
  const [BY_TERROIR, BY_THE_MAP] = ["Recorded by Terroir", "From your storage map"];
  const expected = [
    ["Bought", "What you said"], ["Added to your collection", "Recorded when it was added"], ["Moved to Hall", BY_TERROIR], ["Put in Hall rack", BY_THE_MAP],
    ["Opened", BY_TERROIR], ["Left Hall rack", BY_THE_MAP], ["Poured 750 ml", BY_TERROIR], ["Finished", BY_TERROIR],
  ];
  expect(await told()).toEqual(expected);
  // Each line that Terroir recorded is later than the one before it, all of them since this test began, and it shows its own time.
  const clocks = await page.locator("[data-entry] time").evaluateAll((all) => all.map((one) => {
    const at = one.getAttribute("datetime")!;
    return { at, shown: (one as HTMLElement).innerText, clock: new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) };
  }));
  const times = clocks.map(({ at }) => at);
  expect(times).toHaveLength(expected.length - 1);
  expect(times).toEqual([...new Set([began, ...times, new Date().toISOString()])].sort().slice(1, -1));
  // Yesterday, when midnight came in between.
  for (const { shown, clock } of clocks) expect([`Today, ${clock}`, `Yesterday, ${clock}`]).toContain(shown);
  const line = (title: string) => page.locator("[data-entry]").filter({ has: page.getByRole("heading", { name: title, exact: true }) });
  for (const [title, ...details] of [
    ["Bought", "2021", "At an auction, in a box of six", "How you know: I was there. How sure you are: Sure."], ["Added to your collection", "2 bottles were added together.", "Kept in Kitchen."],
    ["Moved to Hall", "Before: Kitchen."], ["Put in Hall rack", "Row 1, column 2."], ["Left Hall rack", "Row 1, column 2.", "The bottle was opened."], ["Poured 750 ml", "0 ml were left."],
  ]) for (const words of details) await expect(line(title).getByText(words, { exact: true })).toBeVisible();
  await expectSoundPage(page, `/pilot/bottles?id=${target}`, "Vallée");

  // The other bottle of the same wine has none of it, and another member finds nothing there.
  await page.goto(`/pilot/bottles?id=${twin}`);
  await expect(page.getByText("Sealed, 750 ml", { exact: true })).toBeVisible();
  expect(await told()).toEqual([["Added to your collection", "Recorded when it was added"]]);
  await other.goto(`/pilot/bottles?id=${target}`);
  await expect(other.getByText("We can't find this bottle in your collection.")).toBeVisible();
  await expect(other.getByText("Vallée")).toHaveCount(0);
  expect((await other.request.get(`/api/pilot/bottles?view=bottle&id=${target}`)).status()).toBe(404);

  // One file has both bottles, each with the same lines as its page, and what those say.
  await page.goto("/pilot/collection");
  const saving = page.waitForEvent("download");
  await press(page, "Download all histories (CSV)");
  const table = await readTable(await saving);
  const copied = (id: string) => table.filter(({ bottle_id }) => bottle_id === id).map(({ event, recorded_by }) => [event, recorded_by]);
  const slot = { storage: "Hall rack", slot: "Row 1, column 2" };
  const EVENTS: Record<string, string> = { "Moved to Hall": "Moved", "Put in Hall rack": "Put in storage", "Left Hall rack": "Left storage", "Poured 750 ml": "Poured" };
  expect(copied(target)).toEqual(expected.map(([title, source]) => [EVENTS[title] ?? title, source]));
  expect(copied(twin)).toEqual([["Added to your collection", "Recorded when it was added"]]);
  expect(table).toHaveLength(expected.length + 1);
  const [bought, ...recorded] = table.filter(({ bottle_id }) => bottle_id === target);
  expect(bought).toMatchObject({ date_you_gave: "2021", your_words: "At an auction, in a box of six" });
  expect(recorded.map(({ recorded_utc }) => recorded_utc)).toEqual(times);
  expect(recorded).toMatchObject([{ location: "Kitchen", bottles_added: "2" }, { from_location: "Kitchen", location: "Hall" }, slot, {}, slot, { amount_ml: "750", left_ml: "0" }, {}]);
});

/** Each run leaves one invented member with twelve bottles in a rack. */
test("a collector maps a rack from a photo, gives twelve bottles a slot, and finds one again after a reload", async ({ openSession }) => {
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
  await page.getByRole("radio", { name: "I took it myself" }).check();
  await page.locator('input[type="file"]').setInputFiles({ name: "rack.jpg", mimeType: "image/jpeg", buffer: await rackPhoto(page) });
  await expect(page.getByText("1 new photo is ready.")).toBeVisible();
  await page.getByLabel("What photo 1 shows").fill("The rack in the kitchen");
  await press(page, "Add it");
  await expect(page.getByRole("heading", { level: 1, name: "Kitchen rack", exact: true })).toBeVisible();
  await fitToPhoto(page);
  await assertNoSeriousA11yViolations(page, "fitting the slots to a photo");
  await press(page, "Save");
  await expect(page.getByText("Your changes are saved.")).toBeVisible();
  await expect(page.locator("[data-spot]")).toHaveCount(12);
  await liesAt(page, "1/1", 0.246, 0.289);

  // Eleven of one wine go in at once, and the last slot is for the other. Both are pressed on the photo.
  const opening = (row: number, column: number) => press(page, new RegExp(`^Row ${row}, column ${column}: `));
  async function onPhoto(row: number, column: number, centred = true): Promise<void> {
    if (centred) await photoBox(page);
    await page.waitForTimeout(500);
    const spot = (await page.locator(`[data-spot="${row}/${column}"]`).boundingBox())!;
    await page.mouse.click(spot.x + spot.width / 2, spot.y + spot.height / 2);
  }
  await onPhoto(1, 1);
  await sheetSays(page, "Row 1, column 1");
  await page.getByLabel("How many", { exact: true }).fill("11");
  await press(page, /^Put 11 here: .*Colline/);
  await expect(page.getByText(/^11 bottles of .* have a slot now, from Row 1, column 1 to Row 3, column 3\.$/)).toBeVisible();
  await expect(page.locator("[data-spot][data-look=full]")).toHaveCount(11);
  // At the end of the page the photo stays under the finger while a move begins and ends, although a button below it goes and comes back.
  await expect(page.getByRole("button", { name: "Suggest places", exact: true })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const photoTop = async () => Math.round((await page.getByRole("img", { name: "The rack in the kitchen" }).boundingBox())!.y);
  const stood = await photoTop();
  await onPhoto(3, 3, false);
  await sheetSays(page, "Row 3, column 3");
  await press(page, /^Move .*Colline/);
  await expect(page.getByText(/^Moving .*Colline 2018\. Press where it goes\.$/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Suggest places", exact: true })).toBeHidden();
  expect(await photoTop()).toBe(stood);
  await press(page, "Don’t move it");
  await expect(page.getByRole("button", { name: "Suggest places", exact: true })).toBeVisible();
  expect(await photoTop()).toBe(stood);
  await onPhoto(3, 4);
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
  await expect(page.getByRole("search", { name: "Your bottles" }).locator("[data-lit]")).toHaveAttribute("data-lit", "2/2");
  await page.getByRole("link", { name: "Kitchen rack: Row 2, column 2", exact: true }).click();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\./)).toBeVisible();
  await onlyLit(page, "2/2");
  await page.reload();
  await expect(page.getByText(/ is in Row 2, column 2\. That slot is lit\./)).toBeVisible();
  await onlyLit(page, "2/2");
  await liesAt(page, "2/2", 0.358, 0.459);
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
