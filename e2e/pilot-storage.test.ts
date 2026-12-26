import { test } from "@playwright/test";
import { expectSoundPage } from "./sound-page";

/** The Storage lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-storage.test.ts` runs it. */
test("a visitor can open storage and one unit", async ({ page }) => {
  await expectSoundPage(page, "/pilot/storage", "Storage");
  await expectSoundPage(page, "/pilot/storage/unit?id=unit-1", "Storage unit");
});
