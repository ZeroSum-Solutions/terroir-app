import type { Locator, Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, signIn, signOut, signUp } from "./newcomer";
// This `test` keeps no recordings: a journey types passwords.
import { test } from "./open-learn";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Learn lane's journeys. It adds to this file; `pnpm verify:phase e2e/pilot-learn.test.ts` runs it. */
const button = (page: Page | Locator, name: string) => page.getByRole("button", { name, exact: true });
const progress = (page: Page) => page.getByRole("region", { name: "Your progress" });

/** Goes on with Tab alone until `target` has the focus, which must show where it lands. Says what it passed if it never gets there. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  let passed = "";
  for (let stops = 0; stops < 60; stops += 1) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((one) => one === document.activeElement)) {
      await expect(target).toBeInViewport();
      const shows = await target.evaluate((one) => [getComputedStyle(one), getComputedStyle(one, "::after")]
        .some((look) => (look.outlineStyle !== "none" && parseFloat(look.outlineWidth) > 0) || look.boxShadow !== "none"));
      expect(shows, `it shows that ${String(target)} has the focus`).toBe(true);
      return;
    }
    passed += ` | ${await page.evaluate(() => (document.activeElement?.textContent ?? "").trim().slice(0, 40))}`;
  }
  throw new Error(`Tab never got to ${String(target)}. It passed${passed}`);
}
async function typeIn(page: Page, field: Locator, words: string): Promise<void> {
  await tabTo(page, field);
  await page.keyboard.type(words);
}
/** Nothing on these pages takes a press for a moment after what is around it changed. */
async function enter(page: Page): Promise<void> {
  await page.waitForTimeout(500);
  await page.keyboard.press("Enter");
}
/** As `expectSoundPage`, for a page as it stands now, which no address opens. */
async function expectSoundHere(page: Page, shown: Locator, what: string): Promise<void> {
  for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await expect(shown).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `${what} at ${width} px`).toBeLessThanOrEqual(width);
    await assertNoSeriousA11yViolations(page, `${what} at ${width} px`);
  }
}

/**
 * Two people, each in a browser of their own, without a mouse once they have signed in. What a screen reader is given is checked
 * too, by name and order. That is not a pass with a screen reader. Members can't be deleted, so each run leaves its two invented
 * members on the local stack, and the lesson as a row without words.
 */
test("a lesson is written, read and finished with the keyboard alone, and stays finished after a reload and a new sign-in", async ({ openSession, moderators }) => {
  test.setTimeout(420_000);
  const mo = newcomer("Mo Example"), rea = newcomer("Rea Example"), title = `Why corks matter ${mo.handle.slice(-8)}`;
  const moPage = await openSession(), reaPage = await openSession();
  for (const [page, person] of [[moPage, mo], [reaPage, rea]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  moderators.appoint(mo.handle);

  // Mo writes for Terroir. Without a source nothing goes out, and the page goes to the field that needs one.
  await moPage.goto("/pilot/learn");
  await tabTo(moPage, moPage.getByRole("button", { name: /^Your lessons/ }));
  await enter(moPage);
  await tabTo(moPage, button(moPage, "Write a lesson"));
  await enter(moPage);
  const form = moPage.getByRole("form", { name: "Write a lesson" }), source = form.getByRole("group", { name: "Source 1" });
  await expect(form.getByRole("heading", { name: "Write a lesson" })).toBeFocused();
  await typeIn(moPage, form.getByLabel("Title", { exact: true }).first(), title);
  await typeIn(moPage, form.getByLabel("What it is about, in one line"), "What a cork does in a bottle.");
  await typeIn(moPage, form.getByLabel("Heading"), "Air");
  await typeIn(moPage, form.getByLabel("Text", { exact: true }), "A cork lets in a little air.");
  await tabTo(moPage, button(form, "Publish"));
  await enter(moPage);
  await expect(source.getByLabel("Title", { exact: true })).toBeFocused();
  await expect(source.getByText("Name the book, the article or the page.")).toBeVisible();
  await moPage.keyboard.type("The Cork Book");
  await typeIn(moPage, source.getByLabel("Who wrote or published it"), "Example Press");
  await expectSoundHere(moPage, form, "the form of a lesson");
  await tabTo(moPage, button(form, "Publish"));
  await enter(moPage);
  await moPage.waitForURL(({ pathname, searchParams }) => pathname === "/pilot/learn/lesson" && searchParams.has("id"));
  const id = new URL(moPage.url()).searchParams.get("id")!;
  await expect(moPage.getByRole("heading", { level: 1, name: title })).toBeVisible();

  // Rea finds it in the list and reads it.
  await expectSoundPage(reaPage, "/pilot/learn", "Learn");
  const row = reaPage.getByRole("link", { name: title });
  await expect(row).toBeVisible();
  await tabTo(reaPage, row);
  await enter(reaPage);
  await reaPage.waitForURL(({ searchParams }) => searchParams.get("id") === id);
  await expectSoundPage(reaPage, `/pilot/learn/lesson?id=${id}`, title);
  await expect(reaPage.getByRole("main")).toMatchAriaSnapshot(`
    - main:
      - link "All lessons"
      - article:
        - heading "${title}" [level=1]
        - paragraph: What a cork does in a bottle.
        - paragraph: By Terroir
        - paragraph: /^Version 1, published /
        - heading "Air" [level=2]
        - paragraph: A cork lets in a little air.
        - region "Sources":
          - heading "Sources" [level=2]
          - list:
            - listitem: The Cork Book Example Press
      - button "Report this lesson"
      - region "Your progress":
        - button "Mark as done"
  `);

  // She finishes it. What came of it is said, and the focus is there, because the button is gone.
  await tabTo(reaPage, button(progress(reaPage), "Mark as done"));
  await enter(reaPage);
  const said = progress(reaPage).getByRole("status"), finished = (page: Page) => progress(page).getByText(/^You finished this lesson on /);
  await expect(said).toHaveText("Done. It’s in your finished lessons.");
  await expect(said).toBeFocused();
  await expect(finished(reaPage)).toBeVisible();

  await reaPage.reload();
  await expect(finished(reaPage)).toBeVisible();
  await expect(button(progress(reaPage), "Mark as done")).toHaveCount(0);

  // Signed out, she is a visitor: asked for her age first, and then told nothing of what she finished.
  await signOut(reaPage);
  await reaPage.goto(`/pilot/learn/lesson?id=${id}`);
  await reaPage.waitForURL(({ pathname }) => pathname === "/pilot/age");
  await reaPage.getByRole("button", { name: "Yes, I'm 21 or older" }).click();
  await reaPage.waitForURL(({ searchParams }) => searchParams.get("id") === id);
  await expect(reaPage.getByText("Sign in to mark this lesson as done.")).toBeVisible();
  await expect(reaPage.getByText(/finished this lesson/)).toHaveCount(0);

  // After a new sign-in it is still finished, in this browser and in another one.
  const another = await openSession();
  for (const page of [reaPage, another]) {
    await signIn(page, rea);
    await page.goto(`/pilot/learn/lesson?id=${id}`);
    await expect(finished(page)).toBeVisible();
  }
  // It is hers alone: for Mo the same lesson is still open.
  await moPage.reload();
  await expect(button(progress(moPage), "Mark as done")).toBeVisible();

  // It is in her own list, which opens with the keyboard.
  await another.goto("/pilot/learn");
  const list = another.getByRole("button", { name: /^Lessons you finished/ });
  await tabTo(another, list);
  await enter(another);
  await expect(list).toHaveAttribute("aria-expanded", "true");
  await expectSoundHere(another, another.getByRole("link", { name: title }).last(), "the finished lessons");

  // Mo takes the lesson away. That asks first, and the way back has the focus.
  await tabTo(moPage, button(moPage, "Remove this lesson"));
  await enter(moPage);
  await expect(button(moPage, "Keep it")).toBeFocused();
  await moPage.keyboard.press("Tab");
  await expect(button(moPage, "Remove for good")).toBeFocused();
  await enter(moPage);
  await expect(moPage.getByText("The lesson is removed.")).toBeFocused();
  await another.goto(`/pilot/learn/lesson?id=${id}`);
  await expect(another.getByText("We can't find that lesson. It may have been removed.")).toBeVisible();
});
