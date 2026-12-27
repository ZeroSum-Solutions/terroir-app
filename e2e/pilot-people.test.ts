import type { Page } from "@playwright/test";
import { find, newcomer, sheetSays, signIn, signOut, signUp } from "./newcomer";
import { expectSoundPage } from "./sound-page";
// This `test` keeps no recordings: the journey types passwords.
import { expect, test } from "./two-people";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the people, profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "People");
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});

type Me = { accountId: string; marked: boolean; ageConfirmed: boolean; consent: string; profile: { memberId: string; handle: string; displayName: string; audience: string; profileVersion: number } };
async function whoAmI(page: Page): Promise<Me> {
  const response = await page.request.get("/api/pilot/people?view=me");
  expect(response.status()).toBe(200);
  return await response.json() as Me;
}

/**
 * Two people, one after the other, on one shared tablet. Joining writes answers that nobody can delete, so each run leaves
 * its two invented members on the local stack (docs/runbooks/local-stack.md). It uses all five sign-in attempts of a minute.
 */
test("someone joins, signs out and comes back as the same member, and the next person reaches nothing of theirs", async ({ page }) => {
  test.setTimeout(240_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), renamed = { ...ada, name: "Ada of the Cellar" };

  await signUp(page, ada);
  await signIn(page, ada);
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await page.getByLabel("Name", { exact: true }).fill(renamed.name);
  await page.getByRole("radio", { name: /^Only me/ }).check();
  await page.getByRole("button", { name: "Save my profile" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download my data" }).click();
  expect((await saving).suggestedFilename()).toMatch(/^terroir-my-data-.*\.json$/);
  const before = await whoAmI(page);
  expect(before).toMatchObject({ marked: true, ageConfirmed: true, consent: "given", profile: { handle: ada.handle, displayName: renamed.name, audience: "only_me" } });
  await signOut(page);

  await signUp(page, bea);
  await signIn(page, bea);
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(bea.name);
  await expect(page.getByText(ada.handle)).toHaveCount(0);
  await find(page, ada.handle);
  await expect(page.getByText("We found nobody for that.")).toBeVisible();
  await page.goto(`/pilot/people?id=${before.profile.memberId}`);
  await expect(page.getByRole("heading", { name: "We can't find that person" })).toBeVisible();
  const headers = { Origin: new URL(page.url()).origin };
  const asAda = await page.request.post("/api/pilot/people", { headers, data: {
    version: 1, kind: "save_profile", accountId: before.accountId, operationKey: crypto.randomUUID(),
    expectedVersion: before.profile.profileVersion, displayName: "Not Ada", audience: "everyone",
  } });
  expect([asAda.status(), await asAda.json()]).toEqual([409, expect.objectContaining({ code: "ACCOUNT_CHANGED" })]);
  // A member's account never becomes a restaurant's.
  const restaurant = await page.request.post("/api/pilot/setup", { headers, data: { requestKey: crypto.randomUUID(), businessName: "Example Bistro", venueName: "Example Bistro", places: ["Cellar"] } });
  expect(restaurant.status()).toBe(403);
  await signOut(page);

  await signIn(page, renamed);
  expect(await whoAmI(page)).toEqual(before);
  await page.goto("/pilot/people/me");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(renamed.name);
  await expect(page.getByRole("radio", { name: /^Only me/ })).toBeChecked();
  // Bea is open to her followers, so her whole handle finds her, by name only.
  await find(page, bea.handle);
  await page.getByRole("list", { name: "People found" }).getByRole("link", { name: new RegExp(bea.name) }).click();
  await expect(page.getByRole("heading", { level: 1, name: bea.name })).toBeVisible();
  await expect(page.getByText("Only their followers see more here.")).toBeVisible();
  await expect(page.getByText(bea.email)).toHaveCount(0);
  // Bea has to say yes first, so asking to follow her shows nothing more.
  const follow = await page.request.post("/api/pilot/people", { headers, data: {
    version: 1, kind: "follow", accountId: before.accountId, operationKey: crypto.randomUUID(), memberId: new URL(page.url()).searchParams.get("id"),
  } });
  expect([follow.status(), await follow.json()]).toEqual([200, expect.objectContaining({ relation: { iFollow: "requested", followsMe: "no" } })]);
  await page.reload();
  await expect(page.getByText("You asked to follow them.")).toBeVisible();

  const beaId = new URL(page.url()).searchParams.get("id") as string;
  await page.getByRole("button", { name: "Report this profile" }).click();
  await sheetSays(page, "Report this profile");
  await page.getByRole("radio", { name: "Spam or a scam" }).check();
  await page.getByRole("button", { name: "Send report" }).click();
  await sheetSays(page, "Report sent");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await page.getByRole("button", { name: "Block or mute" }).click();
  await sheetSays(page, "Block this person?");
  await page.getByRole("button", { name: "Block", exact: true }).click();
  await sheetSays(page, "Blocked");
  await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).last().click();
  await expect(page.getByRole("heading", { name: "You blocked this person" })).toBeVisible();
  // It holds after a reload, and the search no longer finds her.
  await page.reload();
  await expect(page.getByRole("heading", { name: "We can't find that person" })).toBeVisible();
  await find(page, bea.handle);
  await expect(page.getByText("We found nobody for that.")).toBeVisible();
  const held = await page.request.get("/api/pilot/safety?view=blocks");
  expect([held.status(), await held.json()]).toEqual([200, expect.objectContaining({ body: { rows: [expect.objectContaining({ memberId: beaId })], next: null } })]);
  const undo = await page.request.post("/api/pilot/safety", { headers, data: { version: 1, accountId: before.accountId, operationKey: crypto.randomUUID(), command: { kind: "unblock", memberId: beaId } } });
  expect([undo.status(), await undo.json()]).toEqual([200, expect.objectContaining({ outcome: "done" })]);
  // The block ended the request to follow, and taking it back does not bring that back.
  await page.goto(`/pilot/people?id=${beaId}`);
  await expect(page.getByRole("heading", { level: 1, name: bea.name })).toBeVisible();
  await expect(page.getByText("You asked to follow them.")).toHaveCount(0);
});
