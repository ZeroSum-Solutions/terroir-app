import type { Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, signIn, signUp } from "./newcomer";
import { expectSoundPage } from "./sound-page";
import { expectStory } from "./story-entries";
import { expect } from "./two-people";
// This `test` keeps no recordings: the journey types passwords.
import { test } from "./wine-owners";

/** The Wines lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-wines.test.ts` runs it. */

const originOf = (page: Page) => ({ origin: new URL(page.url()).origin });

/** Adds a page for a wine as somebody read it off a label. The second journey does it with the form. */
async function addWine(page: Page, producer: string, name: string): Promise<string> {
  const { accountId } = await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const wine = { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] };
  const sent = await page.request.post("/api/pilot/wines", { headers: originOf(page), data: {
    version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "add_wine", wine, vintage: 2019, notThese: [] },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { result: { wine: { wineId: string } } }).result.wine.wineId;
}

/** Records a wine in the member's own cellar, which joining gave them. */
async function keepBottle(page: Page, producerName: string, wineName: string): Promise<void> {
  const { actorUserId, scope } = await (await page.request.get("/api/pilot/collection?view=recovery-access")).json() as { actorUserId: string; scope: object };
  const sent = await page.request.post("/api/pilot/collection", { headers: originOf(page), data: {
    version: 1, actorUserId, scope, operationKey: crypto.randomUUID(),
    command: { version: 1, kind: "identity", producerName, wineName, vintageKind: "year", vintageYear: 2019, volumeMl: 750,
      rights: "owner-created", consent: true, consentVersion: "collection-v1", sourceRef: "Read off the label" },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
}

/** Before the first wine page, a browser is asked for its owner's age, and then goes on to that page. A member has said it already. */
async function sayAge(page: Page, id: string): Promise<void> {
  await page.goto(`/pilot/wines?id=${id}`);
  await page.getByRole("button", { name: "Yes, I'm 21 or older" }).click();
  await page.waitForURL(({ pathname }) => pathname === "/pilot/wines");
}

/** Nothing on the page takes a press for a moment after what is around it changed. */
async function press(page: Page, name: string): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  await button.click();
}

async function link(page: Page, wine: string): Promise<void> {
  await press(page, "Link one of your wines");
  await press(page, `This one: ${wine}`);
  await expect(page.getByText("Linked. Only people who can already see that wine see the link.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Remove link: / })).toHaveAccessibleName(`Remove link: ${wine}`);
}

const NO_LINK = "None of your wines is linked to this page.";
const mine = async (page: Page, id: string) => {
  const read = await page.request.get(`/api/pilot/wines?view=mine&id=${id}`);
  return [read.status(), read.ok() ? (await read.json() as { body: { wines: { producer: string }[] } }).body.wines.map(({ producer }) => producer) : null];
};

/**
 * One page for one wine, which a restaurant's release and a collector's bottle both lead to. The names differ, because no
 * name decides that wines are the same: a person does. An account made to join Terroir can never work at a restaurant, so these are two
 * people, and a third works elsewhere. Each run leaves one invented member and one page.
 */
test("a restaurant and a collector link their own wine to one page, and nobody sees a link that isn't theirs", async ({ openSession, page: staff, people: [server, outsider], winePages }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), mark = ada.handle.slice(-8), collector = await openSession();
  const producer = `Domaine Exemple ${mark}`, name = "Cuvée Modèle", ownName = `Cuvée Modèle, my label ${mark}`;
  const atHome = `${producer}, ${ownName}, 2019, Your own cellar, 750 ml`;
  winePages.letServe(server.accountId);
  await signUp(collector, ada);
  await signIn(collector, ada);
  await keepBottle(collector, producer, ownName);
  const id = await addWine(collector, producer, name), address = `/pilot/wines?id=${id}`;

  await expectSoundPage(collector, address, name);
  // The choice is the widest part, so it is opened on the smallest phone too.
  await collector.setViewportSize({ width: 320, height: 568 });
  await expect(collector.getByText(NO_LINK)).toBeVisible();
  await press(collector, "Link one of your wines");
  await expect(collector.getByRole("button", { name: `This one: ${atHome}`, exact: true })).toBeEnabled();
  expect(await collector.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await assertNoSeriousA11yViolations(collector, "the choice of a wine at 320 px");
  await press(collector, "Not now");
  await collector.setViewportSize({ width: 390, height: 844 });
  await link(collector, atHome);
  await expectSoundPage(collector, address, name);
  await expect(collector.getByRole("button", { name: `Remove link: ${atHome}`, exact: true })).toBeVisible();
  await collector.getByRole("link", { name: "2019", exact: true }).click();
  await expect(collector.getByRole("link", { name: "2019", exact: true })).toHaveAttribute("aria-current", "true");

  // The restaurant's own wine is the shared fixture's, whose venue has the run in its name.
  await sayAge(staff, id);
  await expect(staff.getByText(NO_LINK)).toBeVisible();
  await press(staff, "Link one of your wines");
  const choice = staff.getByRole("button", { name: /^This one: / });
  await expect(choice).toHaveAccessibleName(/^This one: Foucault, Clos Rougeard, 2019, Q Fresh Venue A1 .+, 750 ml$/);
  const theirs = (await choice.getAttribute("aria-label") ?? "").replace("This one: ", ""), venue = theirs.split(", ")[3];
  await press(staff, "Not now");
  await link(staff, theirs);
  await staff.reload();
  await expect(staff.getByRole("button", { name: `Remove link: ${theirs}`, exact: true })).toBeVisible();
  expect([await mine(collector, id), await mine(staff, id)]).toEqual([[200, [producer]], [200, ["Foucault"]]]);

  const visitor = await openSession();
  for (const reader of [outsider.page, visitor]) {
    await sayAge(reader, id);
    await expect(reader.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
    await expect(reader.getByRole("region", { name: "About this wine" }).getByText("Gamay")).toBeVisible();
  }
  await expect(outsider.page.getByText(NO_LINK)).toBeVisible();
  await expect(visitor.getByRole("main").getByRole("link", { name: "Sign in", exact: true })).toHaveAttribute("href", `/login?next=${encodeURIComponent(address)}`);
  expect([await mine(outsider.page, id), await mine(visitor, id)]).toEqual([[200, []], [401, null]]);
  for (const [reader, secrets] of [[collector, [venue]], [staff, [ownName, ada.name, ada.handle]], [outsider.page, [venue, ownName, ada.name, ada.handle]], [visitor, [venue, ownName, ada.name, ada.handle]]] as const) {
    // A page could leave out what it should never have been sent.
    const facts = await reader.request.get(`/api/pilot/wines?view=wine&id=${id}`), sent = await facts.text();
    expect(facts.status()).toBe(200);
    for (const secret of secrets) {
      await expect(reader.getByText(secret)).toHaveCount(0);
      expect(sent).not.toContain(secret);
    }
  }

  await press(collector, `Remove link: ${atHome}`);
  await expect(collector.getByText("The link is gone. The wine itself hasn't changed.")).toBeVisible();
  await collector.reload();
  await expect(collector.getByText(NO_LINK)).toBeVisible();
  await staff.reload();
  await expect(staff.getByRole("button", { name: `Remove link: ${theirs}`, exact: true })).toBeVisible();
});

/** Finding by words, adding what isn't there, and finding it again. Each run leaves one invented member and one page. */
test("a member finds no wine, adds it, and a visitor finds it by its words and by its label", async ({ openSession, page: visitor, winePages }) => {
  expect(winePages, "wine pages are switched on for this test").toBeDefined();
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), mark = ada.handle.slice(-8), member = await openSession();
  const producer = `Domaine Exemple ${mark}`, name = "Cuvée Trouvée";
  // Runs before this one left wines with nearly the same words, so only the mark tells this one apart.
  const row = (reader: Page) => reader.getByRole("listitem").filter({ hasText: producer });
  await signUp(member, ada);
  await signIn(member, ada);
  await expectSoundPage(member, "/pilot/wines", "Wines");
  await member.getByLabel("Producer, wine or year").fill(mark);
  await press(member, "Find wines");
  await expect(member.getByText("No wine found.")).toBeVisible();
  await member.getByRole("link", { name: "Add a wine", exact: true }).click();
  await expect(member.getByRole("heading", { level: 1, name: "Add a wine" })).toBeVisible();
  await member.setViewportSize({ width: 320, height: 568 });
  expect(await member.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await assertNoSeriousA11yViolations(member, "the form for a wine at 320 px");
  await member.getByLabel("Producer", { exact: true }).fill(producer);
  await member.getByLabel("Wine", { exact: true }).fill(name);
  await press(member, "Add this wine");
  await expect(member.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();

  await visitor.goto(`/pilot/wines?text=${encodeURIComponent(`${producer} trouvee`)}`);
  await visitor.getByRole("button", { name: "Yes, I'm 21 or older" }).click();
  await expect(row(visitor).getByRole("link", { name: new RegExp(`^${name}`) })).toBeVisible();
  await visitor.goto("/pilot/label");
  await expect(visitor.getByText("We can't read photos yet.")).toBeVisible();
  await visitor.getByRole("textbox").fill(`${producer} ${name} 2019`);
  await press(visitor, "Find wines");
  await expect(row(visitor).getByText("Likely", { exact: true })).toBeVisible();
});

/**
 * A wine's story, on the wine's own page: read it, watch the wine, and find it in the watched list when something is new. Nothing in
 * the database says to a story who added a vintage, so one member can do both halves. Each run leaves one invented member and one page.
 */
test("a member watches a wine, sees what is new in its story, and a visitor reads the same story without a watch", async ({ openSession, page: visitor, winePages }) => {
  expect(winePages, "wine pages are switched on for this test").toBeDefined();
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), mark = ada.handle.slice(-8), member = await openSession();
  const producer = `Domaine Exemple ${mark}`, name = "Cuvée Suivie";
  await signUp(member, ada);
  await signIn(member, ada);
  await expectSoundPage(member, "/pilot/story", "Wines you watch");
  await expect(member.getByRole("heading", { name: "You don’t watch any wines" })).toBeVisible();
  const id = await addWine(member, producer, name);

  await member.setViewportSize({ width: 390, height: 844 });
  await member.goto(`/pilot/wines?id=${id}`);
  const story = member.getByRole("region", { name: "Story" });
  await expect(story.getByText("This wine was added to Terroir.")).toBeVisible();
  await expect(story.getByText("The 2019 vintage was added to Terroir.")).toBeVisible();
  await expect(story.getByText("Added by a member").first()).toBeVisible();
  await press(member, "Watch this wine");
  await expect(story.getByText("Nothing is new since you last read its story.", { exact: false })).toBeVisible();
  await member.goto("/pilot/story");
  await expect(member.getByRole("heading", { name: "Nothing new" })).toBeVisible();

  const { accountId } = await (await member.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const addVintage = async (vintage: number) => {
    const added = await member.request.post("/api/pilot/wines", { headers: originOf(member), data: {
      version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "add_vintage", wineId: id, vintage },
    } });
    expect(added.status(), await added.text()).toBe(200);
  };
  await addVintage(2016);
  await member.reload();
  await expect(member.getByRole("heading", { name: "New about this wine" })).toBeVisible();
  await expect(member.getByRole("listitem").filter({ hasText: producer }).getByText("1 new", { exact: true })).toBeVisible();
  await assertNoSeriousA11yViolations(member, "the watched wines");
  // The list takes no press for a moment after it came, as in `press`.
  await member.waitForTimeout(500);
  await member.getByRole("link", { name: new RegExp(name) }).click();
  await expect(story.getByText("The 2016 vintage was added to Terroir.")).toBeVisible();
  // From new to old, each with who says so, and only what came since is marked.
  const first = { kind: "Wine record", by: "Added by a member" }, next = { ...first, kind: "Wine record, vintage 2019" }, last = { ...first, kind: "Wine record, vintage 2016" };
  await expectStory(story, [{ ...last, isNew: true }, next, first]);
  // That was a visit once its line has been on the screen for a second. So at the next one nothing is new, in the list and in the story.
  const marked = story.getByText("New", { exact: true });
  await expect(async () => {
    await member.goto(`/pilot/wines?id=${id}`);
    await expect(story.getByText("The 2016 vintage was added to Terroir.")).toBeVisible();
    if (await marked.count() > 0) {
      await marked.scrollIntoViewIfNeeded();
      await member.waitForTimeout(2_000);
    }
    await member.goto("/pilot/story");
    await expect(member.getByRole("heading", { name: "Nothing new" })).toBeVisible({ timeout: 5_000 });
  }).toPass({ timeout: 60_000 });
  await member.goto(`/pilot/wines?id=${id}`);
  await expectStory(story, [last, next, first]);
  await expect(story.getByText("Nothing is new since you last read its story.", { exact: false })).toBeVisible();
  // All that comes after that visit is new again, and nothing older is.
  const since = [2013, 2012].map((vintage) => ({ ...first, kind: `Wine record, vintage ${vintage}`, isNew: true }));
  await addVintage(2012);
  await addVintage(2013);
  await member.reload();
  await expectStory(story, [...since, last, next, first]);

  await sayAge(visitor, id);
  await expect(visitor.getByText("The 2016 vintage was added to Terroir.")).toBeVisible();
  await expect(visitor.getByRole("button", { name: "Watch this wine" })).toHaveCount(0);
  expect((await visitor.request.get("/api/pilot/story?view=watched")).status()).toBe(401);
  expect(await (await visitor.request.get(`/api/pilot/story?view=story&wineId=${id}`)).text()).not.toContain(ada.handle);
});
