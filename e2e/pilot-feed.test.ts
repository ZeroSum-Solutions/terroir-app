import type { Locator, Page } from "@playwright/test";
import { assertNoSeriousA11yViolations } from "./a11y";
import { newcomer, sheetSays, signIn, signUp } from "./newcomer";
// This `test` keeps no recordings: the journey types passwords.
import { test } from "./open-feed";
import { expectSoundPage } from "./sound-page";
import { expect } from "./two-people";

/** The Feed lane's journeys. `pnpm verify:phase e2e/pilot-feed.test.ts` runs them. */

/** Nothing on these pages takes a press for a moment after what is around it changed. */
async function press(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeEnabled();
  await page.waitForTimeout(500);
  await target.click();
}
const button = (page: Page | Locator, name: string | RegExp) => page.getByRole("button", { name, exact: true });

/** One invented picture, drawn by the browser. */
async function picture(page: Page): Promise<Buffer> {
  const drawn = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#7a2b3a";
    context.fillRect(0, 0, 600, 400);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  });
  return Buffer.from(drawn, "base64");
}

/** What the server itself answers this reader: a page could leave out what it should never have been sent. */
async function photoFor(page: Page, mediaId: string): Promise<number> {
  const response = await page.request.get(`/api/pilot/media?id=${mediaId}`);
  if (response.status() === 200) expect(response.headers()["cache-control"]).toContain("no-store");
  return response.status();
}
async function readsFor(page: Page, postId: string): Promise<{ status: number[]; text: string }> {
  const answers = [await page.request.get(`/api/pilot/feed?view=post&id=${postId}`), await page.request.get(`/api/pilot/feed?view=comments&id=${postId}`), await page.request.get("/api/pilot/feed?view=latest")];
  return { status: answers.map((answer) => answer.status()), text: (await Promise.all(answers.map((answer) => answer.text()))).join("\n") };
}
async function commentAnyway(page: Page, postId: string): Promise<[number, string]> {
  const { accountId } = await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const sent = await page.request.post("/api/pilot/feed", { headers: { origin: new URL(page.url()).origin }, data: {
    version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "add_comment", postId, replyTo: null, text: "Not wanted here." },
  } });
  return [sent.status(), (await sent.json() as { code: string }).code];
}

/** Opens the case of this post or comment on the desk and decides it. */
async function decide(page: Page, kind: "comment" | "post", id: string, action: string, rule?: string): Promise<void> {
  await page.goto(`/pilot/safety/desk?kind=${kind}&id=${id}`);
  const choice = page.getByRole("radio", { name: action });
  await press(page, choice);
  await expect(choice).toBeChecked();
  if (rule) await page.getByLabel("Which rule was broken?").selectOption({ label: rule });
  await page.getByLabel("Why? Only moderators read this.").fill("An invented reason.");
  await press(page, button(page, action));
  await expect(page.getByText(`Saved: ${action.toLowerCase()}.`)).toBeVisible();
}

/** A visitor's first page of posts asks for it, and then goes on to that page. */
async function sayAge(page: Page): Promise<void> {
  await page.goto("/pilot/feed");
  await page.getByRole("button", { name: "Yes, I'm 21 or older" }).click();
  await page.waitForURL(({ pathname }) => pathname === "/pilot/feed");
}

test("a visitor can open the feed once they have said their age, and a broken link says so", async ({ page }) => {
  await sayAge(page);
  await expectSoundPage(page, "/pilot/feed", "Feed");
  await expectSoundPage(page, "/pilot/feed/post?id=post-1", "Post");
  await expect(page.getByRole("heading", { name: "We can't find that post" })).toBeVisible();
});

/**
 * Three people, each in a browser of their own. Members, reports and decisions can't be deleted, so each run leaves its three
 * invented members, one deleted post, its comments, two reports and four decisions on the local stack.
 */
test("a post with a photo is read and answered, and a moderator, a block and its author each take it away, photo and all", async ({ openSession, moderators }) => {
  test.setTimeout(360_000);
  const tag = crypto.randomUUID().slice(0, 8);
  const ada = newcomer(`Ada Writer ${tag}`), bea = newcomer(`Bea Reader ${tag}`), mo = newcomer(`Mo Moderator ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), moPage = await openSession(), visitor = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const words = `An invented Nebbiolo, ${tag}`, said = `It was open too long, ${tag}`, answer = `Two hours, ${tag}`;

  // Ada shares words and a photo from a phone, and both are there after a reload.
  await expectSoundPage(adaPage, "/pilot/feed", "Feed");
  await adaPage.setViewportSize({ width: 390, height: 844 });
  await adaPage.goto("/pilot/people/me");
  await press(adaPage, adaPage.getByRole("navigation", { name: "Workspace sections" }).getByRole("link", { name: "Home" }));
  await adaPage.waitForURL(({ pathname }) => pathname === "/pilot/feed");
  await press(adaPage, button(adaPage, "Write a post"));
  await assertNoSeriousA11yViolations(adaPage, "writing a post");
  const form = adaPage.getByRole("form", { name: "Write a post" });
  await form.getByLabel("Your words").fill(words);
  await form.getByRole("radio", { name: "I took them myself" }).check();
  await form.locator('input[type="file"]').setInputFiles({ name: "bottle.jpg", mimeType: "image/jpeg", buffer: await picture(adaPage) });
  await expect(form.getByText("1 new photo is ready.")).toBeVisible();
  await form.getByLabel("What photo 1 shows").fill("A bottle on a table");
  await form.getByRole("radio", { name: /^Members/ }).check();
  await press(adaPage, button(form, "Post"));
  await expect(adaPage.getByText("Your post is shared.")).toBeVisible();
  await adaPage.reload();
  const card = (page: Page) => page.getByRole("article", { name: `Post by ${ada.name}` });
  await expect(card(adaPage).getByText(words)).toBeVisible();
  const photo = card(adaPage).getByRole("img", { name: "A bottle on a table" });
  await expect(photo).toBeVisible();
  // Its place is there before the picture is.
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await press(adaPage, card(adaPage).getByRole("link", { name: "Open post (0 comments)" }));
  await adaPage.waitForURL(({ pathname }) => pathname === "/pilot/feed/post");
  const postId = new URL(adaPage.url()).searchParams.get("id")!;
  const theirs = await (await adaPage.request.get(`/api/pilot/feed?view=post&id=${postId}`)).text();
  const mediaId = /"mediaId":"([0-9a-f-]{36})"/.exec(theirs)![1];

  // It is for members: a visitor gets neither the post nor its photo.
  const asVisitor = await visitor.request.get(`/api/pilot/feed?view=post&id=${postId}`);
  expect([asVisitor.status(), (await asVisitor.json() as { code: string }).code]).toEqual([403, "age_needed"]);
  expect(await photoFor(visitor, mediaId)).toBe(403);
  await visitor.goto("/pilot/age");
  await press(visitor, button(visitor, "Yes, I'm 21 or older"));
  await visitor.waitForURL(({ pathname }) => pathname !== "/pilot/age");
  const older = await readsFor(visitor, postId);
  expect(older.status).toEqual([404, 404, 200]);
  expect(older.text).not.toContain(tag);
  expect(await photoFor(visitor, mediaId)).toBe(404);
  expect([await photoFor(beaPage, mediaId), await photoFor(moPage, mediaId)]).toEqual([200, 200]);

  // Bea finds it, answers, and Ada answers her.
  await beaPage.goto("/pilot/feed");
  await expect(card(beaPage).getByText(words)).toBeVisible();
  await expectSoundPage(beaPage, `/pilot/feed/post?id=${postId}`, "Post");
  await beaPage.getByLabel("Your comment").fill(said);
  await press(beaPage, button(beaPage, "Send"));
  await expect(beaPage.getByText("Your comment is saved.")).toBeVisible();
  await adaPage.reload();
  await press(adaPage, button(adaPage, `Reply to ${bea.name}`));
  await adaPage.getByLabel("Your reply").fill(answer);
  await press(adaPage, button(adaPage, "Send"));
  await expect(adaPage.getByText("Your comment is saved.")).toBeVisible();
  await beaPage.reload();
  const comments = (page: Page) => page.getByRole("list", { name: "Comments" }).getByRole("listitem");
  await expect(comments(beaPage)).toHaveCount(2);
  await expect(comments(beaPage).filter({ hasText: answer })).toContainText(`Replying to ${bea.name}`);
  for (const width of [320, 1440]) {
    await beaPage.setViewportSize({ width, height: 800 });
    expect(await beaPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await assertNoSeriousA11yViolations(beaPage, `a post with comments at ${width} px`);
  }

  // Bea reports it, and a moderator hides it from her, photo and all, and brings it back.
  await press(beaPage, button(beaPage, "Report this post"));
  await sheetSays(beaPage, "Report this post");
  await beaPage.getByRole("radio", { name: "Spam or a scam" }).check();
  await button(beaPage, "Send report").click();
  await sheetSays(beaPage, "Report sent");
  moderators.appoint(mo.handle);
  await decide(moPage, "post", postId, "Hide it", "Spam or a scam");
  const gone = async (page: Page) => {
    const reads = await readsFor(page, postId);
    expect(reads.status).toEqual([404, 404, 200]);
    for (const trace of [words, said, answer, mediaId]) expect(reads.text).not.toContain(trace);
    expect(await photoFor(page, mediaId)).toBe(404);
    expect(await commentAnyway(page, postId)).toEqual([404, "FEED_NOT_FOUND"]);
    await page.goto(`/pilot/feed/post?id=${postId}`);
    await expect(page.getByRole("heading", { name: "We can't find that post" })).toBeVisible();
  };
  await gone(beaPage);
  await decide(moPage, "post", postId, "Bring it back");
  expect(await photoFor(beaPage, mediaId)).toBe(200);
  await beaPage.goto(`/pilot/feed/post?id=${postId}`);
  await expect(beaPage.getByText(words)).toBeVisible();
  for (const each of [said, answer]) await expect(comments(beaPage).filter({ hasText: each })).toHaveCount(1);
  await expect(comments(beaPage)).toHaveCount(2);

  // Ada reports Bea's comment, and a moderator hides only that one and brings it back.
  await adaPage.reload();
  await press(adaPage, comments(adaPage).filter({ hasText: said }).getByRole("button", { name: "Report this comment" }));
  await sheetSays(adaPage, "Report this comment");
  await adaPage.getByRole("radio", { name: "Spam or a scam" }).check();
  await button(adaPage, "Send report").click();
  await sheetSays(adaPage, "Report sent");
  const listed = await (await moPage.request.get(`/api/pilot/feed?view=comments&id=${postId}`)).json() as { body: { rows: { commentId: string; text?: string }[] } };
  const { commentId } = listed.body.rows.find(({ text }) => text === said)!;
  await decide(moPage, "comment", commentId, "Hide it", "Spam or a scam");
  for (const page of [adaPage, moPage]) {
    const reads = await readsFor(page, postId);
    expect([reads.status, reads.text.includes(words), reads.text.includes(answer), reads.text.includes(said)]).toEqual([[200, 200, 200], true, true, false]);
  }
  await adaPage.reload();
  await expect(comments(adaPage).filter({ hasText: answer })).toBeVisible();
  await expect(adaPage.getByText(said)).toHaveCount(0);
  await decide(moPage, "comment", commentId, "Bring it back");
  moderators.dismiss(mo.handle);

  // Ada blocks Bea from her comment: neither has the other's words, and the photo that Bea saw is closed to her.
  await adaPage.reload();
  await expect(comments(adaPage)).toHaveCount(2);
  await press(adaPage, comments(adaPage).filter({ hasText: said }).getByRole("button", { name: "Block or mute" }));
  await sheetSays(adaPage, "Block this person?");
  await button(adaPage, "Block").click();
  await sheetSays(adaPage, "Blocked");
  await button(adaPage.getByRole("dialog"), "Close").first().click();
  await expect(adaPage.getByText(said)).toHaveCount(0);
  await expect(comments(adaPage).filter({ hasText: answer })).toContainText("Replying to a comment that isn't shown");
  expect((await readsFor(adaPage, postId)).text).not.toContain(said);
  await gone(beaPage);
  // Somebody else still has the post and its photo. A block between the two closes her comment to everybody.
  const others = await readsFor(moPage, postId);
  expect([others.status, others.text.includes(words), others.text.includes(answer), others.text.includes(said)]).toEqual([[200, 200, 200], true, true, false]);
  expect(await photoFor(moPage, mediaId)).toBe(200);

  // Ada deletes it. Its words and its photo go for everybody, and the comments stay.
  await press(adaPage, button(adaPage, "Delete this post"));
  await press(adaPage, button(adaPage, "Delete it"));
  await expect(adaPage.getByText("Your post is deleted.")).toBeVisible();
  await expect(adaPage.getByText(words)).toHaveCount(0);
  await expect(adaPage.getByRole("img", { name: "A bottle on a table" })).toHaveCount(0);
  await moPage.goto(`/pilot/feed/post?id=${postId}`);
  await expect(moPage.getByText("This post was deleted. The comments below it stay.")).toBeVisible();
  await expect(comments(moPage).filter({ hasText: answer })).toBeVisible();
  expect((await readsFor(moPage, postId)).text).not.toContain(words);
  expect([await photoFor(moPage, mediaId), await photoFor(beaPage, mediaId)]).toEqual([404, 404]);
  expect(await commentAnyway(moPage, postId)).toEqual([404, "FEED_NOT_FOUND"]);
});

/** Each run leaves one invented member, a wine, two posts and a comment. */
test("a post names a wine, and a visitor reads it in the feed, on its own page and on the page of the wine", async ({ openSession }) => {
  test.setTimeout(240_000);
  const ada = newcomer("Ada Writer"), tag = ada.handle.slice(-8), page = await openSession(), visitor = await openSession();
  await signUp(page, ada);
  await signIn(page, ada);
  const producer = `Domaine Exemple ${tag}`, wine = `Cuvée Publique ${tag}`, forAll = `Opened one tonight, ${tag}`, forMembers = `And a second one, ${tag}`;
  const { accountId } = await (await page.request.get("/api/pilot/people?view=me")).json() as { accountId: string };
  const tell = async (lane: string, command: object) => {
    const sent = await page.request.post(`/api/pilot/${lane}`, { headers: { origin: new URL(page.url()).origin }, data: { version: 1, accountId, operationKey: crypto.randomUUID(), command } });
    expect(sent.status(), await sent.text()).toBe(200);
    return await sent.json() as { postId: string; result: { wine: { wineId: string } } };
  };
  const { wineId } = (await tell("wines", { kind: "add_wine", wine: { producer, name: wine, style: "red", country: "France", region: null, grapes: ["Gamay"] }, vintage: 2019, notThese: [] })).result.wine;

  // Ada finds the wine while she writes, on a phone.
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/pilot/feed");
  await press(page, button(page, "Write a post"));
  const form = page.getByRole("form", { name: "Write a post" });
  await form.getByLabel("Your words").fill(forAll);
  await press(page, button(form, "Add a wine"));
  await sheetSays(page, "Choose a wine");
  await page.getByLabel("Producer, wine or year").fill(tag);
  await press(page, button(page, "Find wines"));
  await press(page, page.getByRole("list", { name: "Wines for your post" }).getByRole("button").first());
  await press(page, button(page, "2019"));
  await expect(form.getByRole("region", { name: "Wines in your post" }).getByRole("listitem")).toContainText(wine);
  await assertNoSeriousA11yViolations(page, "writing a post with a wine");
  await press(page, form.getByRole("radio", { name: /^Everyone/ }));
  await expect(form.getByRole("radio", { name: /^Everyone/ })).toBeChecked();
  await press(page, button(form, "Post"));
  await expect(page.getByText("Your post is shared.")).toBeVisible();
  const card = (where: Page, words: string) => where.getByRole("article").filter({ hasText: words });
  await expect(card(page, forAll).getByRole("link", { name: new RegExp(wine) })).toHaveAttribute("href", new RegExp(`/pilot/wines\\?id=${wineId}`));
  await press(page, card(page, forAll).getByRole("link", { name: "Open post (0 comments)" }));
  await page.waitForURL(({ pathname }) => pathname === "/pilot/feed/post");
  const postId = new URL(page.url()).searchParams.get("id")!;
  await tell("feed", { kind: "add_comment", postId, replyTo: null, text: `It was open too long, ${tag}` });
  await tell("feed", { kind: "create_post", asPage: null, audience: "members", text: forMembers, wines: [{ wineId, editionId: null }], photos: null });

  // A visitor finds it in all three places, and never the one for members.
  const findsOnlyThePublicOne = async () => {
    await expect(card(visitor, forAll)).toBeVisible();
    await expect(visitor.getByText(forMembers)).toHaveCount(0);
  };
  await sayAge(visitor);
  await expectSoundPage(visitor, "/pilot/feed", "Feed");
  await findsOnlyThePublicOne();
  await expectSoundPage(visitor, `/pilot/wines?id=${wineId}`, wine);
  await findsOnlyThePublicOne();
  await expectSoundPage(visitor, `/pilot/feed/post?id=${postId}`, "Post");
  await findsOnlyThePublicOne();
  await expect(visitor.getByRole("list", { name: "Comments" }).getByRole("listitem")).toContainText(`It was open too long, ${tag}`);
  await expect(visitor.getByText("You're signed out")).toBeVisible();
  for (const name of ["Send", "Report this post", "Block or mute"]) await expect(button(visitor, name)).toHaveCount(0);

  // Once it is for members, no visitor has it any more.
  await page.reload();
  await press(page, page.getByText("Show it to fewer people"));
  await page.getByRole("form", { name: "Show it to fewer people" }).getByRole("radio", { name: /^Members/ }).check();
  await press(page, button(page, "Save"));
  await expect(page.getByText("Saved. The new choice counts from now on.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "We can't find that post" })).toBeVisible();
  expect((await readsFor(visitor, postId)).text).not.toContain(tag);
});
