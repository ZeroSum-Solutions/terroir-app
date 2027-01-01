import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";
import { createPilotFreshFixture, createPilotMembers, type PilotFreshFixture, type PilotMembers } from "../src/test/fixtures/pilot-fresh";
import { submitSignIn } from "./sign-in";

export { expect };

/** Someone signed in, in a browser session of their own. */
export type Person = { page: Page; accountId: string };

/**
 * `test` with two signed-in people who share nothing: other cookies, other accounts, other businesses. `openSession` below
 * is the only way a spec gets a second session, so each reaches the app under test and nothing else (playwright.config.ts).
 *
 * The accounts are the shared fixture's, so this runs only through `pnpm verify:phase`; any other way the fixture refuses.
 * They have not joined Terroir. The same two serve every test and every file of one run, with a new pair after a failure,
 * and they are removed at the end. So a spec clears what it writes and never commits stock.
 * Each test signs in twice, and sign-in takes five a minute: a third test waits for the limit (./sign-in.ts).
 */
export const test = base.extend<{ openSession: () => Promise<Page>; people: [Person, Person]; unfinished: Person; newMembers: () => Promise<PilotMembers> }, { accounts: () => Promise<PilotFreshFixture>; fixture: PilotFreshFixture }>({
  // They would record a password. scripts/local/browser-run.mjs turns off the copy of the page that a failure would leave.
  trace: ["off", { scope: "worker" }],
  video: ["off", { scope: "worker" }],
  screenshot: ["off", { scope: "worker" }],

  // Two steps, so that the clean-up is in place before the first account is made: a run stopped in between leaves none.
  accounts: [async ({}, provide) => {
    let making: Promise<PilotFreshFixture> | undefined;
    await provide(() => making ??= createPilotFreshFixture());
    const made = await making?.catch(() => undefined);
    if (made) expect((await made.cleanup()).kind).toBe("removed");
  }, { scope: "worker", timeout: 60_000 }],
  fixture: [async ({ accounts }, provide) => { await provide(await accounts()); }, { scope: "worker", timeout: 60_000 }],

  /** A new page that nobody is signed in to, in a session of its own. They all close at the end of the test. */
  openSession: async ({ browser }, provide) => {
    const opened: BrowserContext[] = [];
    try {
      await provide(async () => {
        const context = await browser.newContext();
        opened.push(context);
        return await context.newPage();
      });
    } finally {
      await Promise.all(opened.map((context) => context.close()));
    }
  },

  people: async ({ openSession, page, fixture }, provide, testInfo) => {
    // On a fresh machine the server compiles the sign-in page first. Added to the test's own time, as ./sign-in.ts adds its wait.
    testInfo.setTimeout(testInfo.timeout + 60_000);
    const other = await openSession();
    for (const [tab, actor] of [[page, fixture.actors.a1], [other, fixture.actors.b1]] as const) {
      await submitSignIn(tab, actor);
      // The page goes there by itself after the answer. Without this, that could undo a spec's first `goto`.
      await tab.waitForURL("**/pilot/start**");
    }
    await provide([{ page, accountId: fixture.actors.a1.id }, { page: other, accountId: fixture.actors.b1.id }]);
  },

  // Two steps here too, for the same reason as `accounts`.
  newMembers: async ({}, provide) => {
    let making: Promise<PilotMembers> | undefined;
    await provide(() => making ??= createPilotMembers());
    const made = await making?.catch(() => undefined);
    if (made) expect((await made.cleanup()).kind).toBe("removed");
  },
  /** Somebody who made an account of their own and did not finish joining, signed in on `page`. Removed after the test, so it can't join. */
  unfinished: async ({ page, newMembers }, provide, testInfo) => {
    testInfo.setTimeout(testInfo.timeout + 60_000);
    const { accounts: { m1 } } = await newMembers();
    await submitSignIn(page, m1);
    await page.waitForURL("**/pilot/people/join**"); // The app takes them there by itself, as `people` above.
    await provide({ page, accountId: m1.id });
  },
});
