import { test } from "@playwright/test";
import { expectSoundPage } from "./sound-page";

/** The Clubs lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-clubs.test.ts` runs it. */
test("a visitor can open clubs, one club and one tasting", async ({ page }) => {
  await expectSoundPage(page, "/pilot/clubs", "Clubs");
  await expectSoundPage(page, "/pilot/clubs/club?id=club-1", "Club");
  await expectSoundPage(page, "/pilot/clubs/event?id=event-1", "Tasting");
});
