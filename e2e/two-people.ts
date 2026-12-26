import { expect, test as base, type Browser, type Page } from "@playwright/test";
import { createPilotFreshFixture, createPilotMembers, type PilotFreshFixture, type PilotMembers } from "../src/test/fixtures/pilot-fresh";
import { submitSignIn, type SignInActor } from "./sign-in";

export { expect };

/** Someone signed in, in a browser session of their own. */
export type Person = { page: Page; accountId: string };
/** Someone who made an account for themselves, without a restaurant. They are new in every test, and join only by `join`. */
export type Member = Person & { join: () => ReturnType<PilotMembers["join"]> };

/** Signs two accounts in, each in cookies of its own. `home` is where the app takes them by itself after the answer. */
async function sideBySide(browser: Browser, page: Page, [one, two]: [SignInActor, SignInActor], home: string, run: (other: Page) => Promise<void>) {
  // On a fresh machine the server compiles the sign-in page first. Added to the test's own time, as ./sign-in.ts adds its wait.
  base.info().setTimeout(base.info().timeout + 60_000);
  const context = await browser.newContext();
  try {
    const other = await context.newPage();
    for (const [tab, actor] of [[page, one], [other, two]] as const) {
      await submitSignIn(tab, actor);
      await tab.waitForURL(home); // Without this, a spec's first `goto` can lose to it.
    }
    await run(other);
  } finally {
    await context.close();
  }
}

/**
 * `test` with two signed-in people who share nothing: other cookies, other accounts. `people` work in two restaurants and
 * have not joined Terroir. `members` have no restaurant. A test asks for one pair, never both. This is the only way a spec
 * gets a second session, so both reach the app under test and nothing else (playwright.config.ts).
 *
 * The accounts are the shared fixture's, so this runs only through `pnpm verify:phase`; any other way the fixture refuses.
 * The same two `people` serve every test and every file of one run, with a new pair after a failure, and they are removed
 * at the end. So a spec clears what it writes and never commits stock. Each test gets its own `members`, removed after it.
 * One who joined stays in the local database, because joining can't be undone.
 * Each test signs in twice, and sign-in takes five a minute: a third test waits for the limit (./sign-in.ts).
 */
export const test = base.extend<{
  people: [Person, Person]; members: [Member, Member]; memberAccounts: () => Promise<PilotMembers>; memberFixture: PilotMembers;
}, { accounts: () => Promise<PilotFreshFixture>; fixture: PilotFreshFixture }>({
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

  memberAccounts: [async ({}, provide) => {
    let making: Promise<PilotMembers> | undefined;
    await provide(() => making ??= createPilotMembers());
    await (await making?.catch(() => undefined))?.cleanup();
  }, { timeout: 60_000 }],
  memberFixture: [async ({ memberAccounts }, provide) => { await provide(await memberAccounts()); }, { timeout: 60_000 }],

  people: async ({ browser, page, fixture: { actors: { a1, b1 } } }, provide) => {
    await sideBySide(browser, page, [a1, b1], "**/pilot/start**", (other) => provide([{ page, accountId: a1.id }, { page: other, accountId: b1.id }]));
  },
  members: async ({ browser, page, memberFixture: { accounts: { m1, m2 }, join } }, provide) => {
    await sideBySide(browser, page, [m1, m2], "**/pilot/people/join**", (other) =>
      provide([{ page, accountId: m1.id, join: () => join("m1") }, { page: other, accountId: m2.id, join: () => join("m2") }]));
  },
});
