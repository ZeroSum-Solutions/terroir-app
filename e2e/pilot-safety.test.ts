import type { Locator, Page } from "@playwright/test";
// This `test` keeps no recordings: the journey types passwords.
import { test } from "./moderator";
import { find, newcomer, sheetSays, signIn, signUp } from "./newcomer";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Safety lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-safety.test.ts` runs it. */

/** Nothing on these pages takes a press for a moment after what is around it changed, so that a double tap decides nothing. */
async function press(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeVisible();
  // What is still being read would come in that moment and take the press with it.
  await expect(page.getByRole("status", { includeHidden: true }).filter({ hasText: /^(Loading|Reading the case again)…$/ })).toHaveCount(0);
  await page.waitForTimeout(500);
  await target.click();
}

/** What the Safety API itself answers this person: a page could leave out what it should never have been sent. */
async function asked(page: Page, query: string, command?: object): Promise<{ status: number; text: string }> {
  if (!command) {
    const read = await page.request.get(`/api/pilot/safety${query}`);
    return { status: read.status(), text: await read.text() };
  }
  const { accountId } = await (await page.request.get("/api/pilot/safety?view=standing")).json() as { accountId: string };
  const sent = await page.request.post("/api/pilot/safety", {
    headers: { origin: new URL(page.url()).origin }, data: { version: 1, accountId, operationKey: crypto.randomUUID(), command },
  });
  return { status: sent.status(), text: await sent.text() };
}

/** Decides the open case. */
async function decide(page: Page, action: string, why: string, rule?: string): Promise<void> {
  const choice = page.getByRole("radio", { name: action });
  await press(page, choice);
  await expect(choice).toBeChecked();
  if (rule) await page.getByLabel("Which rule was broken?").selectOption({ label: rule });
  await page.getByLabel("Why? Only moderators read this.").fill(why);
  await press(page, page.getByRole("button", { name: action, exact: true }));
  await expect(page.getByText(`Saved: ${action.toLowerCase()}.`)).toBeVisible();
}

/**
 * Three people, each in a browser of their own. Members, reports and decisions can't be deleted, so each run leaves its three
 * invented members, one closed report and two decisions on the local stack. It uses three of the five sign-in attempts of a minute.
 */
test("a report reaches a moderator, who hides the profile and brings it back, and each person sees only their side", async ({ openSession, moderators }) => {
  test.setTimeout(240_000);
  const tag = crypto.randomUUID().slice(0, 8);
  const ada = newcomer(`Ada Reporter ${tag}`), bea = newcomer(`Bea Reported ${tag} of a Long Invented Name`), mo = newcomer(`Mo Moderator ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), moPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }

  await find(adaPage, bea.handle);
  await adaPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bea.name) }).click();
  await adaPage.getByRole("button", { name: "Report this profile" }).click();
  await sheetSays(adaPage, "Report this profile");
  await adaPage.getByRole("radio", { name: "Spam or a scam" }).check();
  await adaPage.getByRole("button", { name: "Send report" }).click();
  await sheetSays(adaPage, "Report sent");

  // Being a member opens nothing here.
  await moPage.goto("/pilot/safety/desk");
  await expect(moPage.getByText("Only moderators can open this.")).toBeVisible();
  moderators.appoint(mo.handle);
  await expectSoundPage(moPage, "/pilot/safety", "Safety");
  await press(moPage, moPage.getByRole("link", { name: "Open the moderation desk" }));
  await expect(moPage.getByRole("heading", { name: "Open cases" })).toBeVisible();
  // What is decided on a page of its own is one press away.
  for (const [link, heading] of [["Producer claims", "Producer claims"], ["Wine pages", "Two pages, one wine?"]]) {
    await press(moPage, moPage.getByRole("link", { name: link, exact: true }));
    await expect(moPage.getByRole("heading", { level: 1, name: heading, exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(moPage.getByText("Only moderators can open this.")).toHaveCount(0);
    await moPage.goto("/pilot/safety/desk");
  }
  const theCase = moPage.getByRole("link", { name: new RegExp(`Profile of .*${bea.name}`) });
  const further = moPage.getByRole("button", { name: "Show later cases" });
  await expect(theCase.or(further).first()).toBeVisible();
  // The oldest cases come first, and other runs may have left some.
  while (!(await theCase.isVisible())) {
    const more = moPage.waitForResponse((response) => response.url().includes("view=desk") && response.url().includes("after="));
    await press(moPage, further);
    await more;
    await expect(theCase.or(moPage.locator("button:enabled", { hasText: "Show later cases" })).first()).toBeVisible();
  }
  await press(moPage, theCase);
  await expect(moPage.getByRole("heading", { name: new RegExp(`Profile of .*${bea.name}`) })).toBeVisible();
  await expect(moPage.getByRole("listitem").filter({ hasText: "Spam or a scam" }).first()).toBeVisible();
  // On a small phone her name wraps in the copy. What wraps stands further in than where a line starts, so nobody can write a line that isn't there.
  await moPage.setViewportSize({ width: 320, height: 640 });
  const [name, ...others] = await moPage.locator("blockquote").first().evaluate((copy) => [...copy.querySelectorAll("p > span > span")].map((line) => {
    const words = document.createRange(), edge = copy.getBoundingClientRect().left;
    words.selectNodeContents(line);
    return [...words.getClientRects()].filter(({ width }) => width > 0).map(({ left }) => Math.round(left - edge));
  }));
  expect(name.length).toBeGreaterThan(1);
  for (const [first, ...wrapped] of [name, ...others]) {
    expect(first).toBe(0);
    for (const left of wrapped) expect(left).toBeGreaterThanOrEqual(16);
  }
  // The desk never says who reported it.
  const item = { kind: "member_profile", id: new URL(moPage.url()).searchParams.get("id")! };
  const caseQuery = `?view=case&kind=${item.kind}&id=${item.id}`;
  const shown = await asked(moPage, caseQuery);
  expect(shown.status).toBe(200);
  for (const trace of [ada.name, ada.handle, ada.email]) {
    expect(await moPage.content()).not.toContain(trace);
    expect(shown.text).not.toContain(trace);
  }
  await decide(moPage, "Hide it", "An invented reason.", "Spam or a scam");

  await find(adaPage, bea.handle);
  await expect(adaPage.getByText("We found nobody for that.")).toBeVisible();
  await expectSoundPage(adaPage, "/pilot/safety", "Safety");
  await expect(adaPage.getByText("A moderator acted on it.")).toBeVisible();
  const adasReports = await asked(adaPage, "?view=reports");
  expect(JSON.parse(adasReports.text).body.rows).toHaveLength(1);
  for (const trace of [bea.name, bea.handle, item.id, mo.name, mo.handle, "An invented reason."]) expect(adasReports.text).not.toContain(trace);

  await expectSoundPage(beaPage, "/pilot/safety", "Safety");
  await expect(beaPage.getByText("A moderator hid your profile.")).toBeVisible();
  // She learns the rule, and neither who reported or decided nor what the moderator wrote.
  await expect(beaPage.getByText("Reason: spam or a scam.")).toBeVisible();
  const notices = await asked(beaPage, "?view=notices");
  expect(notices.status).toBe(200);
  for (const trace of [ada.name, ada.handle, mo.name, mo.handle, "An invented reason."]) {
    expect(await beaPage.content()).not.toContain(trace);
    expect(notices.text).not.toContain(trace);
  }
  // Neither of them has what is the other's.
  for (const [page, query] of [[beaPage, "?view=reports"], [adaPage, "?view=notices"]] as const) {
    const other = await asked(page, query);
    expect(other.status).toBe(200);
    expect(JSON.parse(other.text).body.rows).toEqual([]);
  }
  const lift = { kind: "decide", item, decision: { action: "restore" }, note: "Not hers to decide.", seen: { reports: 1, decisions: 1, suspensions: 0 } };
  for (const refused of [await asked(beaPage, "?view=desk&state=open"), await asked(beaPage, caseQuery), await asked(beaPage, "", lift)]) {
    expect(refused.status).toBe(403);
    expect(refused.text).toContain("SAFETY_NOT_MODERATOR");
  }
  await beaPage.goto("/pilot/safety/desk");
  await expect(beaPage.getByText("Only moderators can open this.")).toBeVisible();

  await decide(moPage, "Bring it back", "Another invented reason.");
  await find(adaPage, bea.handle);
  await expect(adaPage.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bea.name) })).toBeVisible();

  moderators.dismiss(mo.handle);
  await moPage.reload();
  await expect(moPage.getByText("Only moderators can open this.")).toBeVisible();
});
