import { test } from "@playwright/test";
import { expectSoundPage } from "./sound-page";

/** The Market lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-market.test.ts` runs it. */
test("a visitor can open the market and one listing", async ({ page }) => {
  await expectSoundPage(page, "/pilot/market", "Market");
  await expectSoundPage(page, "/pilot/market/listing?id=listing-1", "Listing");
});
