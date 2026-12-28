import { test } from "@playwright/test";
import { expectSoundPage } from "./sound-page";

/** The Feed lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-feed.test.ts` runs it. */
test("a visitor can open the feed and one post", async ({ page }) => {
  await expectSoundPage(page, "/pilot/feed", "Feed");
  await expectSoundPage(page, "/pilot/feed/post?id=post-1", "Post");
});
