import { expectSoundPage } from "./sound-page";
import { expect, test } from "./two-people";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the people, profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "People");
  await expectSoundPage(page, "/pilot/people/me", "Your profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});

test("a member who has not joined is sent to join from the home page", async ({ members }) => {
  for (const { page, accountId } of members) {
    await page.goto("/pilot");
    await expect(page).toHaveURL("/pilot/people/join");
    const response = await page.request.get("/api/pilot/workspaces");
    expect(await response.json()).toMatchObject({ accountId, member: true, contexts: [] });
  }
});
