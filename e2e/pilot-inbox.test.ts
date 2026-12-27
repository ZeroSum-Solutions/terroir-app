import type { Page } from "@playwright/test";
import { expectSoundPage } from "./sound-page";
import { expect, test } from "./two-people";

/** The Inbox lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-inbox.test.ts` runs it. */
const workspaces = async (page: Page) => {
  const response = await page.request.get("/api/pilot/workspaces");
  return { status: response.status(), accountId: (await response.json() as { accountId?: string }).accountId };
};

test("two people have the inbox open side by side, each as themselves, and one signing out leaves the other signed in", async ({ people: [one, two] }) => {
  for (const { page, accountId } of [one, two]) {
    await expectSoundPage(page, "/pilot/inbox", "Inbox");
    expect(await workspaces(page)).toEqual({ status: 200, accountId });
  }
  expect(one.accountId).not.toBe(two.accountId);

  await one.page.goto("/pilot");
  await one.page.getByRole("button", { name: "Sign out" }).first().click();
  await expect(one.page.getByRole("heading", { name: "Sign in to Terroir" })).toBeVisible();
  expect((await workspaces(one.page)).status).toBe(401);
  expect(await workspaces(two.page)).toEqual({ status: 200, accountId: two.accountId });
});
