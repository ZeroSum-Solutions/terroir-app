import type { Locator, Page } from "@playwright/test";
import { newcomer, sheetSays, signIn, signUp } from "./newcomer";
// This `test` keeps no recordings: the journey types passwords.
import { test } from "./open-producers";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Producers lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-producers.test.ts` runs it. */

/** Nothing on these pages takes a press for a moment after what is around it changed, so that a double tap decides nothing. */
async function press(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  await page.waitForTimeout(500);
  await target.click();
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("a visitor can open the producers and the pages for a team, and is asked to sign in there", async ({ page }) => {
  await expectSoundPage(page, "/pilot/producers", "Producers");
  await expectSoundPage(page, "/pilot/producers/manage", "Your producers");
  await expect(page.getByRole("heading", { name: "You’re signed out" })).toBeVisible();
});

/**
 * Three people, each in a browser of their own. Members, pages and decisions can't be deleted, so each run leaves its three
 * invented members and one producer on the local stack. It uses three of the five sign-in attempts of a minute.
 */
test("a member adds and claims a producer, a moderator says yes, and the team edits the page and grows, unseen by readers", async ({ openSession, moderators }) => {
  test.setTimeout(300_000);
  const tag = crypto.randomUUID().slice(0, 8), producer = `Example Cellars ${tag}`, about = `We pick by hand. ${tag}`;
  const ada = newcomer(`Ada Winemaker ${tag}`), bea = newcomer(`Bea Colleague ${tag}`), mo = newcomer(`Mo Moderator ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), moPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }

  // Ada adds what is missing. The page belongs to nobody yet.
  await adaPage.goto("/pilot/producers");
  await adaPage.getByRole("link", { name: "Add a missing producer" }).click();
  // The page before it has a search field with the same label.
  await expect(adaPage.getByRole("heading", { level: 1, name: "Add a producer" })).toBeVisible();
  await adaPage.getByLabel("Name of the producer").fill(producer);
  await adaPage.getByLabel("Country", { exact: true }).selectOption("ES");
  await button(adaPage, "Add producer").click();
  await expect(adaPage.getByRole("heading", { level: 1, name: producer })).toBeVisible();
  const id = new URL(adaPage.url()).searchParams.get("id")!, address = `/pilot/producers?id=${id}`, team = `/pilot/producers/manage?id=${id}`;
  await expect(adaPage.getByText("Nobody from this producer runs this page now.")).toBeVisible();
  await press(adaPage, button(adaPage, "Claim this page"));
  await sheetSays(adaPage, "Claim this page");
  await adaPage.getByLabel(/^How do you work with/).fill("I make the wine here.");
  await button(adaPage, "Send claim").click();
  await sheetSays(adaPage, "Claim sent");
  await adaPage.getByRole("dialog").getByRole("button", { name: "Close" }).click();

  // A claim that waits gives nothing, and only a moderator sees it.
  await adaPage.goto(team);
  await expect(adaPage.getByText("You aren't on this producer's team.")).toBeVisible();
  await moPage.goto("/pilot/producers/manage?claims=waiting");
  await expect(moPage.getByRole("button", { name: `Decide: ${producer}, @${ada.handle}` })).toHaveCount(0);
  await expect(moPage.getByRole("alert").filter({ hasText: /\S/ })).toBeVisible();
  moderators.appoint(mo.handle);
  await expectSoundPage(moPage, `/pilot/producers/manage?claims=waiting&of=${id}`, "Producer claims");
  await press(moPage, button(moPage, `Decide: ${producer}, @${ada.handle}`));
  await sheetSays(moPage, "Decide this claim");
  await moPage.getByLabel("Why?", { exact: true }).fill("An invented reason.");
  await press(moPage, button(moPage, "Accept"));
  await expect(moPage.getByText(`You accepted the claim. ${producer} has a team now.`)).toBeVisible();

  // Ada writes the page's own words, and asks Bea to join.
  await adaPage.goto(team);
  await adaPage.getByRole("link", { name: "Change the page" }).click();
  await adaPage.getByLabel("Region (optional)").fill("Priorat");
  await adaPage.getByLabel("About (optional)").fill(about);
  await button(adaPage, "Save page").click();
  await expect(adaPage.getByText("The page is saved.")).toBeVisible();
  await expectSoundPage(adaPage, team, "Producer team");
  await adaPage.getByLabel("Their handle").fill(bea.handle);
  await button(adaPage, "Find").click();
  await press(adaPage, button(adaPage, `Invite @${bea.handle}`));
  await sheetSays(adaPage, "Invite this person?");
  await button(adaPage, "Send invitation").click();
  await expect(adaPage.getByText(`You invited @${bea.handle}.`)).toBeVisible();

  await expectSoundPage(beaPage, "/pilot/producers/manage", "Your producers");
  await press(beaPage, button(beaPage, `Answer the invitation: ${producer}`));
  await sheetSays(beaPage, "Join this team?");
  await button(beaPage, "Join the team").click();
  await beaPage.goto(team);
  await expect(beaPage.getByText("You are a writer.", { exact: false }).first()).toBeVisible();
  // A writer can't change the page, whatever the browser sends.
  const { accountId, body: { teams } } = await (await beaPage.request.get(`/api/pilot/producers?view=mine`)).json() as { accountId: string; body: { teams: { pageId: string; placeId: string }[] } };
  const { placeId } = teams.find(({ pageId }) => pageId === id)!;
  const save = async () => {
    const sent = await beaPage.request.post("/api/pilot/producers", {
      headers: { origin: new URL(beaPage.url()).origin },
      data: { version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "save_page", pageId: id, placeId, expectedVersion: 2, name: producer, region: null, about: "Not hers to say." } },
    });
    return [sent.status(), (await sent.json() as { code?: string }).code];
  };
  expect(await save()).toEqual([403, "PRODUCER_MANAGERS_ONLY"]);

  // Somebody else reads the words, and nothing that tells who wrote them or who is on the team.
  await expectSoundPage(moPage, address, producer);
  await expect(moPage.getByText(about)).toBeVisible();
  const read = await moPage.request.get(`/api/pilot/producers?view=page&id=${id}`), shown = `${await moPage.content()}${await read.text()}`;
  expect(read.status()).toBe(200);
  for (const person of [ada, bea]) for (const trace of [person.name, person.handle, person.email]) expect(shown).not.toContain(trace);

  // Off the team, the very next request is refused.
  await adaPage.goto(team);
  await press(adaPage, button(adaPage, `Change what @${bea.handle} does on the team`));
  await sheetSays(adaPage, "What they do on the team");
  await button(adaPage, "Remove from the team").click();
  await expect(adaPage.getByText("They are off the team.")).toBeVisible();
  expect(await save()).toEqual([403, "PRODUCER_NOT_ON_TEAM"]);
  expect((await beaPage.request.get(`/api/pilot/producers?view=team&id=${id}`)).status()).toBe(403);

  // The last manager hears first that the team ends with them.
  await adaPage.reload();
  await press(adaPage, button(adaPage, "Leave the team"));
  await sheetSays(adaPage, "End this team?");
  await button(adaPage, "Leave and end the team").click();
  await expect(adaPage.getByText(`You left the team of ${producer}.`)).toBeVisible();
  await moPage.goto(address);
  await expect(moPage.getByText("Nobody from this producer runs this page now.")).toBeVisible();
  await expect(moPage.getByText(about)).toBeVisible();
  moderators.dismiss(mo.handle);
});
