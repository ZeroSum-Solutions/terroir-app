import type { Page } from "@playwright/test";
import { expectSoundPage } from "./sound-page";
// This `test` keeps no recordings: the journey types passwords.
import { expect, test } from "./two-people";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the people, profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "People");
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});

type Newcomer = { name: string; handle: string; email: string; password: string };

function newcomer(name: string): Newcomer {
  const run = crypto.randomUUID().replaceAll("-", "");
  return { name, handle: `${name.split(" ")[0].toLowerCase()}_${run.slice(0, 12)}`, email: `journey-${run}@example.test`, password: crypto.randomUUID() };
}

/** Playwright's own message holds what was typed. */
async function typePassword(page: Page, label: string, { password }: Newcomer): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(password).catch(() => { throw new Error(`"${label}" could not be filled.`); });
}

async function signUp(page: Page, person: Newcomer): Promise<void> {
  await page.goto("/pilot/people/join");
  await page.getByLabel("Email address", { exact: true }).fill(person.email);
  await typePassword(page, "Password", person);
  await typePassword(page, "Password again", person);
  await page.getByLabel("Handle", { exact: true }).fill(person.handle);
  await page.getByLabel("Name", { exact: true }).fill(person.name);
  await page.getByLabel("Country you live in").selectOption("US");
  await page.getByRole("checkbox", { name: "I am 21 or older" }).check();
  await page.getByRole("checkbox", { name: "I agree to the member terms" }).check();
  await page.getByRole("button", { name: "Create my account" }).click();
  await expect(page.getByRole("heading", { name: "Now sign in" })).toBeVisible();
}

/** Signs in from the join page, which then welcomes a member by name. */
async function signIn(page: Page, person: Newcomer): Promise<void> {
  await page.goto("/login?next=/pilot/people/join");
  await page.getByLabel("Work email").fill(person.email);
  await typePassword(page, "Password", person);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/pilot/people/join");
  await expect(page.getByRole("heading", { name: `Welcome, ${person.name}` })).toBeVisible();
  await expect(page.getByText(`@${person.handle}`, { exact: true })).toBeVisible();
}

async function signOut(page: Page): Promise<void> {
  await page.goto("/pilot/account");
  await page.getByRole("button", { name: "Sign out on this device" }).click();
  await page.waitForURL("**/login**");
  await page.goto("/pilot/people/me");
  await expect(page.getByText("Sign in to see your profile.")).toBeVisible();
}

async function find(page: Page, handle: string): Promise<void> {
  await page.goto("/pilot/people");
  await page.getByLabel("Handle", { exact: true }).fill(handle);
  await page.getByRole("button", { name: "Find", exact: true }).click();
}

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
});
