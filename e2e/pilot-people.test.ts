import { test } from "@playwright/test";
import { expectSoundPage } from "./sound-page";

/** The People lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-people.test.ts` runs it. */
test("a visitor can open the profile and join pages", async ({ page }) => {
  await expectSoundPage(page, "/pilot/people", "Profile");
  await expectSoundPage(page, "/pilot/people/join", "Join Terroir");
});
