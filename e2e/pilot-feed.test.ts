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
async function picture(page: Page, color = "#7a2b3a"): Promise<Buffer> {
  const drawn = await page.evaluate((color) => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 600, height: 400 });
    const context = canvas.getContext("2d")!;
    context.fillStyle = color;
    context.fillRect(0, 0, 600, 400);
    return canvas.toDataURL("image/jpeg").split(",")[1];
  }, color);
  return Buffer.from(drawn, "base64");
}

/** What the server itself answers this reader: a page could leave out what it should never have been sent. */
async function photoFor(page: Page, mediaId: string): Promise<number> {
  const response = await page.request.get(`/api/pilot/media?id=${mediaId}`);
  if (response.status() === 200) expect(response.headers()["cache-control"]).toContain("no-store");
  return response.status();
}
/** Sends one invented photo as the photo picker does, and returns its id. */
async function photoOf(page: Page, accountId: string): Promise<string> {
  const buffer = await picture(page, "#2b3a7a");
  const sourceSha256 = await page.evaluate(async (bytes) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)))].map((byte) => byte.toString(16).padStart(2, "0")).join(""), [...buffer]);
  const sent = await page.request.post("/api/pilot/media", { headers: { origin: new URL(page.url()).origin }, multipart: {
    request: JSON.stringify({ version: 1, accountId, operationKey: crypto.randomUUID(), command: { kind: "upload", sourceSha256, sourceBytes: buffer.length, rights: "took_it", rightsVersion: "media-rights-test-1" } }),
    photo: { name: "bottle.jpg", mimeType: "image/jpeg", buffer },
  } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { photo: { mediaId: string } }).photo.mediaId;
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
  // As in `expectSoundPage`: the development server compiles two pages here.
  test.info().setTimeout(test.info().timeout + 20_000);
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
 * invented members, one wine page, one post, a deleted one, its comments, three reports and six decisions on the local stack.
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

  // One for everyone, with a wine and a photo, is gone from each place where readers find it: for who reported it, its writer, a member who moderates, and a visitor.
  const everyone = [beaPage, adaPage, moPage, visitor], open = `An invented Dolcetto, ${tag}`;
  const { accountId, profile: { memberId } } = await (await adaPage.request.get("/api/pilot/people?view=me")).json() as { accountId: string; profile: { memberId: string } };
  const send = async <Answer>(lane: string, command: object) => {
    const sent = await adaPage.request.post(`/api/pilot/${lane}`, { headers: { origin: new URL(adaPage.url()).origin }, data: { version: 1, accountId, operationKey: crypto.randomUUID(), command } });
    expect(sent.status(), await sent.text()).toBe(200);
    return await sent.json() as Answer;
  };
  const { result: { wine: { wineId } } } = await send<{ result: { wine: { wineId: string } } }>("wines", { kind: "add_wine", vintage: 2019, notThese: [],
    wine: { producer: `Domaine Exemple ${tag}`, name: "Cuvée Cachée", style: "red", country: "France", region: null, grapes: ["Dolcetto"] } });
  const openPhoto = await photoOf(adaPage, accountId);
  const { postId: openId } = await send<{ postId: string }>("feed", { kind: "create_post", asPage: null, audience: "everyone", text: open, wines: [{ wineId, editionId: null }],
    photos: { shown: [], photos: [{ mediaId: openPhoto, description: "A bottle on a shelf" }] } });
  /** By its own address, and in the lists for readers: the newest posts, its writer's, its wine's, and the story of that wine. The writer's own copy of their data keeps it. */
  const places = [`feed?view=post&id=${openId}`, "feed?view=latest", `feed?view=person&id=${memberId}`, `feed?view=wine&id=${wineId}`, `story?view=story&wineId=${wineId}`];
  const findsIt = async (page: Page) => ({
    photo: await photoFor(page, openPhoto),
    found: await Promise.all(places.map(async (address) => {
      const answer = await page.request.get(`/api/pilot/${address}`), text = await answer.text();
      return [answer.status(), [open, openId, openPhoto].filter((trace) => text.includes(trace)).length];
    })),
  });
  const allHaveIt = async () => { for (const page of everyone) expect(await findsIt(page)).toEqual({ photo: 200, found: places.map(() => [200, 3]) }); };
  await allHaveIt();
  await beaPage.goto(`/pilot/feed/post?id=${openId}`);
  await press(beaPage, button(beaPage, "Report this post"));
  await sheetSays(beaPage, "Report this post");
  await beaPage.getByRole("radio", { name: "Spam or a scam" }).check();
  await button(beaPage, "Send report").click();
  await sheetSays(beaPage, "Report sent");
  await decide(moPage, "post", openId, "Hide it", "Spam or a scam");
  for (const page of everyone) {
    // Only the one who took the photo and a moderator, for the desk, still get that file by its own address.
    expect(await findsIt(page)).toEqual({ photo: page === adaPage || page === moPage ? 200 : 404, found: places.map((_, index) => [index === 0 ? 404 : 200, 0]) });
    await page.goto(`/pilot/feed/post?id=${openId}`);
    await expect(page.getByRole("heading", { name: "We can't find that post" })).toBeVisible();
    await expect(page.getByText(open)).toHaveCount(0);
  }
  await decide(moPage, "post", openId, "Bring it back");
  await allHaveIt();

  // Ada reports Bea's comment, and a moderator hides only that one and brings it back.
  await adaPage.goto(`/pilot/feed/post?id=${postId}`);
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

type Me = { accountId: string; profile: { memberId: string; profileVersion: number } };
type Sent = { code?: string; pageId: string; claimId: string; postId: string; commentId: string; postVersion: number; result: { wine: { wineId: string } } };
/** Who is signed in on a page, and sending commands as them. `tell` wants one carried out. */
function teller() {
  const known = new Map<Page, Me>();
  const me = async (page: Page) => {
    if (!known.has(page)) known.set(page, await (await page.request.get("/api/pilot/people?view=me")).json() as Me);
    return known.get(page)!;
  };
  const ask = async (page: Page, lane: string, command: object) => {
    // A visitor has no account, and a command that names none is refused for its form.
    const { accountId = crypto.randomUUID() } = await me(page);
    // The people lane takes a command's own fields beside these.
    const data = { version: 1, accountId, operationKey: crypto.randomUUID(), ...(lane === "people" ? command : { command }) };
    const sent = await page.request.post(`/api/pilot/${lane}`, { headers: { origin: new URL(page.url()).origin }, data });
    return { status: sent.status(), answer: await sent.json() as Sent };
  };
  const tell = async (page: Page, lane: string, command: object) => {
    const { status, answer } = await ask(page, lane, command);
    expect(status, JSON.stringify(answer)).toBe(200);
    return answer;
  };
  return { me, ask, tell };
}
/** A moderator accepts the claim, and the first of the team asks somebody in to write for it. Gives that person's id. */
async function gather(tell: ReturnType<typeof teller>["tell"], { pageId, claimId }: { pageId: string; claimId: string }, lead: Page, moderator: Page, writer: Page, handle: string): Promise<string> {
  await tell(moderator, "producers", { kind: "decide_claim", claimId, accept: true, note: "An invented reason.", claimsSeen: 1 });
  const { people: [{ memberId }] } = await (await lead.request.get(`/api/pilot/people?view=find&handle=${handle}`)).json() as { people: { memberId: string }[] };
  await tell(lead, "producers", { kind: "invite", pageId, memberId, role: "writer" });
  const invites = await (await writer.request.get("/api/pilot/producers?view=my_invites")).json() as { body: { rows: { inviteId: string }[] } };
  await tell(writer, "producers", { kind: "answer_invite", pageId, inviteId: invites.body.rows[0].inviteId, accept: true });
  return memberId;
}

/** Each run leaves three invented members, one producer with its team, one wine, two posts and a comment. */
test("a team writes as its producer's page, everybody reads it there, and only the team learns who wrote it", async ({ openSession, moderators }) => {
  test.setTimeout(360_000);
  // Names of this run alone: the feed still has what other runs wrote, and no answer to others than the team may name these two.
  const tag = crypto.randomUUID().slice(0, 8), ada = newcomer(`Ada Manager ${tag}`), bea = newcomer(`Bea Writer ${tag}`), mo = newcomer("Mo Reader");
  const adaPage = await openSession(), beaPage = await openSession(), moPage = await openSession(), visitor = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const { ask, tell } = teller();

  // A producer whose team is Ada, who runs it, and Bea, who writes for it.
  const producer = `Bodega Ejemplo ${tag}`, wine = `Cosecha ${tag}`;
  const { pageId } = await tell(adaPage, "producers", { kind: "add_page", name: producer, country: "ES" });
  const { claimId } = await tell(adaPage, "producers", { kind: "claim", pageId, statement: "I make the wine here." });
  const post = { kind: "create_post", asPage: pageId, audience: "everyone", text: `Too early. ${tag}`, wines: [], photos: null };
  expect(await ask(adaPage, "feed", post)).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
  moderators.appoint(mo.handle);
  const memberId = await gather(tell, { pageId, claimId }, adaPage, moPage, beaPage, bea.handle);
  const { wineId } = (await tell(adaPage, "wines", { kind: "add_wine", wine: { producer, name: wine, style: "red", country: "Spain", region: null, grapes: ["Garnacha"] }, vintage: 2021, notThese: [] })).result.wine;

  // Bea writes as the page, on a phone.
  await beaPage.setViewportSize({ width: 320, height: 640 });
  await beaPage.goto(`/pilot/producers?id=${pageId}`);
  const words = `We start to pick on Monday. ${tag}`;
  await press(beaPage, button(beaPage, `Write as ${producer}`));
  await sheetSays(beaPage, `Write as ${producer}`);
  const form = beaPage.getByRole("form").filter({ has: beaPage.getByLabel("Your words") });
  await form.getByLabel("Your words").fill(words);
  await press(beaPage, button(form, "Add a wine"));
  await sheetSays(beaPage, "Choose a wine");
  await beaPage.getByLabel("Producer, wine or year").fill(tag);
  await press(beaPage, button(beaPage, "Find wines"));
  await press(beaPage, beaPage.getByRole("list", { name: "Wines for your post" }).getByRole("button").first());
  await press(beaPage, button(beaPage, "2021"));
  await expect(form.getByRole("region", { name: "Wines in your post" }).getByRole("listitem")).toContainText(wine);
  // What a page says is never for its writer alone.
  await expect(form.getByRole("radio", { name: /^Members/ })).toBeVisible();
  await expect(form.getByRole("radio", { name: /^Only me/ })).toHaveCount(0);
  await assertNoSeriousA11yViolations(beaPage, "writing as a producer");
  await press(beaPage, form.getByRole("radio", { name: /^Everyone/ }));
  await expect(form.getByRole("radio", { name: /^Everyone/ })).toBeChecked();
  await press(beaPage, button(form, "Post"));
  await expect(beaPage.getByText("The post is shared.")).toBeVisible();
  const card = (where: Page) => where.getByRole("article").filter({ hasText: words }).filter({ hasNotText: "Write as" }).last();
  await expect(card(beaPage)).toBeVisible();
  await press(beaPage, card(beaPage).getByRole("link", { name: "Open post (0 comments)" }));
  await beaPage.waitForURL(({ pathname }) => pathname === "/pilot/feed/post");
  const postId = new URL(beaPage.url()).searchParams.get("id")!;
  await expect(beaPage.getByRole("button", { name: "Delete this post" })).toBeVisible();
  await expect(beaPage.getByText("Show it to fewer people")).toBeVisible();
  const { postId: second } = await tell(adaPage, "feed", { ...post, audience: "members", text: `For members. ${tag}` });
  // Nobody outside the team writes for it, and no colleague chooses for the writer.
  expect(await ask(adaPage, "feed", { kind: "change_audience", postId, expectedVersion: 1, audience: "members" })).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
  expect(await ask(moPage, "feed", post)).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
  expect(await ask(moPage, "feed", { kind: "delete_post", postId })).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
  // Mo blocked Bea and learns nothing by it: the post is there as for everybody, and takes a comment.
  await tell(moPage, "safety", { kind: "block", memberId });
  await tell(moPage, "feed", { kind: "add_comment", postId, replyTo: null, text: `I will come and look. ${tag}` });

  // A visitor and another member read it on the page, in the feed, on its own page and below its wine. It names the producer and nobody.
  await sayAge(visitor);
  for (const reader of [visitor, moPage]) {
    await expectSoundPage(reader, `/pilot/producers?id=${pageId}`, producer);
    await expect(card(reader)).toBeVisible();
    await expect(reader.getByText(`For members. ${tag}`)).toHaveCount(reader === visitor ? 0 : 1);
    await expect(button(reader, `Write as ${producer}`)).toHaveCount(0);
    await expectSoundPage(reader, `/pilot/feed/post?id=${postId}`, "Post");
    await expect(card(reader).getByRole("link", { name: producer, exact: true })).toHaveAttribute("href", `/pilot/producers?id=${pageId}`);
    await expect(reader.getByText("posted by a team member")).toBeVisible();
    await reader.goto("/pilot/feed");
    await expect(card(reader)).toBeVisible();
    await reader.goto(`/pilot/wines?id=${wineId}`);
    await expect(card(reader)).toBeVisible();
    const list = await reader.request.get(`/api/pilot/feed?view=producer&id=${pageId}`), others = await readsFor(reader, postId);
    expect([list.status(), ...others.status]).toEqual([200, 200, 200, 200]);
    const all = `${await list.text()}\n${others.text}`;
    expect(all).toContain(words);
    expect(all).toContain(`I will come and look. ${tag}`);
    for (const person of [ada, bea]) for (const trace of [person.name, person.handle]) expect(all).not.toContain(trace);
  }
  // No list of what Bea posted has it, not even her own: such a list would say who wrote it.
  for (const reader of [visitor, beaPage]) {
    const hers = await reader.request.get(`/api/pilot/feed?view=person&id=${memberId}`);
    expect([hers.status(), (await hers.json() as { body: { rows: unknown[] } }).body.rows]).toEqual([200, []]);
  }

  // The team sees who acted, and its manager deletes what Bea wrote.
  await adaPage.goto(`/pilot/producers/manage?id=${pageId}`);
  const history = adaPage.getByRole("region", { name: "What was done" });
  await expect(history).toContainText(`@${bea.handle} wrote a post`);
  await expect(history).toContainText(`@${ada.handle} wrote a post`);
  const byBea = history.getByRole("listitem").filter({ hasText: `@${bea.handle} wrote a post` });
  await expect(byBea.getByRole("link")).toHaveAttribute("href", `/pilot/feed/post?id=${postId}`);
  await adaPage.goto(`/pilot/feed/post?id=${postId}`);
  await press(adaPage, button(adaPage, "Delete this post"));
  await press(adaPage, button(adaPage, "Delete it"));
  await expect(adaPage.getByText(words)).toHaveCount(0);
  await moPage.goto(`/pilot/producers?id=${pageId}`);
  await expect(moPage.getByText(`For members. ${tag}`)).toBeVisible();
  await expect(moPage.getByText(words)).toHaveCount(0);
  const left = await visitor.request.get(`/api/pilot/feed?view=producer&id=${pageId}`);
  expect([left.status(), (await left.json() as { body: { rows: unknown[] } }).body.rows]).toEqual([200, []]);
  await adaPage.goto(`/pilot/producers/manage?id=${pageId}`);
  await expect(history).toContainText(`@${ada.handle} deleted a post`);
  await expect(byBea).toHaveCount(1);
  await expect(byBea.getByRole("link")).toHaveCount(0);
  expect((await readsFor(moPage, second)).text).toContain(`For members. ${tag}`);
  moderators.dismiss(mo.handle);
});

/** Each run leaves four invented members, one producer with its team, one wine, two posts and a comment. */
test("who follows a producer reads what it shares with its followers, and its team isn't told who follows", async ({ openSession, moderators }) => {
  test.setTimeout(360_000);
  const tag = crypto.randomUUID().slice(0, 8), ada = newcomer(`Ada Manager ${tag}`), bea = newcomer(`Bea Writer ${tag}`), cleo = newcomer(`Cleo Follower ${tag}`), mo = newcomer(`Mo Reader ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), cleoPage = await openSession(), moPage = await openSession(), visitor = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [cleoPage, cleo], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  await sayAge(visitor);
  const { me, ask, tell } = teller(), producer = `Bodega Ejemplo ${tag}`;
  const { pageId } = await tell(adaPage, "producers", { kind: "add_page", name: producer, country: "ES" });
  const { claimId } = await tell(adaPage, "producers", { kind: "claim", pageId, statement: "I make the wine here." });
  moderators.appoint(mo.handle);
  const memberId = await gather(tell, { pageId, claimId }, adaPage, moPage, beaPage, bea.handle);
  moderators.dismiss(mo.handle);
  const { wineId } = (await tell(adaPage, "wines", { kind: "add_wine", wine: { producer, name: `Cosecha ${tag}`, style: "red", country: "Spain", region: null, grapes: ["Garnacha"] }, vintage: 2021, notThese: [] })).result.wine;

  // What a read gives, and which of this run's posts a list has.
  const read = async (page: Page, lane: string, query: string) => {
    const answer = await page.request.get(`/api/pilot/${lane}?${query}`), text = await answer.text();
    return { status: answer.status(), text, ...JSON.parse(text) as { code?: string; body?: { rows?: { text?: string; kind?: string; name?: string; target?: object }[]; iFollow?: boolean; me?: { iFollow: string } } } };
  };
  const has = async (page: Page, query: string) => {
    const { status, body } = await read(page, "feed", query);
    expect(status, query).toBe(200); // Nothing and no answer aren't the same.
    return (body?.rows ?? []).flatMap(({ text }) => text?.endsWith(`. ${tag}`) ? [text.replace(`. ${tag}`, "")] : []);
  };
  const following = "view=following", everywhere = ["view=latest", `view=producer&id=${pageId}`, `view=wine&id=${wineId}`];
  const target = { kind: "producer_page", id: pageId }, mine = async (page: Page) => [(await read(page, "feed", `view=follow&kind=producer_page&id=${pageId}`)).body?.iFollow, (await read(page, "producers", `view=page&id=${pageId}`)).body?.me?.iFollow];

  // Cleo follows the page, twice, which is once. Mo follows Bea, who writes for it, and not the page.
  expect(await mine(cleoPage)).toEqual([false, "no"]);
  for (let n = 0; n < 2; n += 1) expect(await tell(cleoPage, "feed", { kind: "follow", target })).toMatchObject({ kind: "follow", target });
  expect(await mine(cleoPage)).toEqual([true, "yes"]);
  expect((await read(cleoPage, "feed", "view=follows")).body?.rows).toMatchObject([{ kind: "producer_page", name: producer }]);
  expect((await ask(visitor, "feed", { kind: "follow", target })).status).toBe(401);
  for (const view of [following, "view=follows"]) expect((await read(visitor, "feed", view)).status).toBe(401);
  for (const page of [adaPage, beaPage, moPage]) expect((await read(page, "feed", "view=follows")).body?.rows).toEqual([]);

  await tell(moPage, "people", { kind: "follow", memberId });
  await tell(beaPage, "people", { kind: "answer_follow", memberId: (await me(moPage)).profile.memberId, accept: true });

  const post = { kind: "create_post", asPage: pageId, text: null, wines: [{ wineId, editionId: null }], photos: null };
  const share = (page: Page, text: string, audience: string) => tell(page, "feed", { ...post, audience, text: `${text}. ${tag}` });
  const inside = await share(adaPage, "Come to the cellar", "followers"), wide = await share(beaPage, "We start to pick", "everyone");
  // Who follows it and who works there have the one for followers in every list. Nobody else has, and its link finds nothing for them.
  for (const page of [cleoPage, adaPage, beaPage]) for (const query of everywhere) expect(await has(page, query), query).toEqual(["We start to pick", "Come to the cellar"]);
  for (const query of everywhere) expect([await has(moPage, query), await has(visitor, query)], query).toEqual([["We start to pick"], ["We start to pick"]]);
  for (const page of [moPage, visitor]) expect(await read(page, "feed", `view=post&id=${inside.postId}`)).toMatchObject({ status: 404, code: "FEED_NOT_FOUND" });
  // To work there is not to follow, and to follow Bea isn't either: what Bea wrote for the page would name her there. And no answer names a writer to those who may not know.
  expect([await has(cleoPage, following), await has(adaPage, following), await has(beaPage, following), await has(moPage, following)]).toEqual([["We start to pick", "Come to the cellar"], [], [], []]);
  for (const query of [following, ...everywhere, `view=post&id=${inside.postId}`, `view=person&id=${memberId}`]) {
    const { status, text } = await read(cleoPage, "feed", query);
    expect(status).toBe(200);
    for (const person of [ada, bea]) for (const trace of [person.name, person.handle]) expect(text).not.toContain(trace);
  }

  // Cleo opens it and writes below it. The team can read that, and Mo can't.
  await expectSoundPage(cleoPage, `/pilot/feed/post?id=${inside.postId}`, "Post");
  await expect(cleoPage.getByText("Shared with followers")).toBeVisible();
  await cleoPage.getByLabel("Your comment").fill(`I will be there. ${tag}`);
  await press(cleoPage, button(cleoPage, "Send"));
  await expect(cleoPage.getByRole("list", { name: "Comments" })).toContainText(`I will be there. ${tag}`);
  expect(await has(adaPage, `view=comments&id=${inside.postId}`)).toEqual(["I will be there"]);
  expect((await read(moPage, "feed", `view=comments&id=${inside.postId}`)).status).toBe(404);

  // Bea shows the other one to fewer people, on its page: no visitor has it any more. And then to fewer again: Mo hasn't either.
  await beaPage.goto(`/pilot/feed/post?id=${wide.postId}`);
  await press(beaPage, beaPage.getByText("Show it to fewer people"));
  const fewer = beaPage.getByRole("form", { name: "Show it to fewer people" });
  await fewer.getByRole("radio", { name: /^Members/ }).check();
  await expect(fewer.getByRole("radio", { name: /^Only me/ })).toHaveCount(0);
  await press(beaPage, button(beaPage, "Save"));
  await expect(beaPage.getByText("Saved. The new choice counts from now on.")).toBeVisible();
  for (const query of everywhere) expect([await has(moPage, query), await has(visitor, query)], query).toEqual([["We start to pick"], []]);
  const narrow = { kind: "change_audience", postId: wide.postId, expectedVersion: 2 };
  expect(await tell(beaPage, "feed", { ...narrow, audience: "followers" })).toMatchObject({ postId: wide.postId, postVersion: 3 });
  for (const query of everywhere) expect(await has(moPage, query), query).toEqual([]);
  expect(await has(cleoPage, following)).toEqual(["We start to pick", "Come to the cellar"]);
  narrow.expectedVersion = 3;
  expect(await ask(beaPage, "feed", { ...narrow, audience: "only_me" })).toMatchObject({ status: 400, answer: { code: "FEED_REQUEST_INVALID" } });
  expect(await ask(beaPage, "feed", { ...narrow, audience: "members" })).toMatchObject({ status: 409, answer: { code: "FEED_AUDIENCE_FIXED" } });
  for (const page of [adaPage, moPage]) expect(await ask(page, "feed", { ...narrow, audience: "followers" })).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
  await adaPage.goto(`/pilot/producers/manage?id=${pageId}`);
  const history = adaPage.getByRole("region", { name: "What was done" });
  await expect(history).toContainText(`@${bea.handle} changed a post`);
  await expect(history).not.toContainText(cleo.handle);
  for (const page of [adaPage, beaPage]) {
    const { status, text } = await read(page, "inbox", "view=notices");
    expect(status).toBe(200);
    for (const trace of [cleo.name, cleo.handle]) expect(text).not.toContain(trace);
  }

  // Cleo's own records say that they follow. Once they don't, what was for followers is closed, and their comment is still theirs.
  const records = async () => ((await read(cleoPage, "feed", "view=records")).body?.rows ?? []).map(({ kind, target: of, text }) => of ?? `${kind}: ${text}`);
  expect(await records()).toEqual([`comment: I will be there. ${tag}`, target]);
  for (let n = 0; n < 2; n += 1) expect(await tell(cleoPage, "feed", { kind: "unfollow", target })).toMatchObject({ kind: "unfollow", target });
  expect([await mine(cleoPage), await has(cleoPage, following), await records()]).toEqual([[false, "no"], [], [`comment: I will be there. ${tag}`]]);
  for (const query of everywhere) expect(await has(cleoPage, query), query).toEqual([]);
  expect((await read(cleoPage, "feed", `view=post&id=${inside.postId}`)).status).toBe(404);
});

/** Each run leaves four invented members, nine posts, three comments and two blocks. */
test("one person's posts stand on their page, and only a moderator gets their comments in one list", async ({ openSession, moderators }) => {
  test.setTimeout(360_000);
  const tag = crypto.randomUUID().slice(0, 8), ada = newcomer(`Ada Host ${tag}`), bea = newcomer(`Bea Poster ${tag}`), cleo = newcomer(`Cleo Guest ${tag}`), mo = newcomer(`Mo Moderator ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), cleoPage = await openSession(), moPage = await openSession(), visitor = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [cleoPage, cleo], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const { me, ask, tell } = teller();
  type Row = { postId: string; text: string; commentId: string; state?: string; replyTo?: string | null; kind?: string };
  const list = async (page: Page, query: string) => {
    const answer = await page.request.get(`/api/pilot/feed?${query}`);
    const { code, body } = await answer.json() as { code?: string; body?: { rows: Row[] } };
    return { status: answer.status(), code, rows: body?.rows ?? [] };
  };
  const write = (page: Page, text: string, audience = "everyone") => tell(page, "feed", { kind: "create_post", asPage: null, audience, text: `${text}. ${tag}`, wines: [], photos: null });
  const say = (page: Page, postId: string, text: string, replyTo: string | null = null) => tell(page, "feed", { kind: "add_comment", postId, replyTo, text: `${text}. ${tag}` });
  const { memberId, profileVersion } = (await me(beaPage)).profile, posts = `view=person&id=${memberId}`, comments = `view=person_comments&id=${memberId}`;
  const texts = ({ rows }: { rows: Row[] }) => rows.map(({ text }) => text.replace(`. ${tag}`, ""));

  // A new profile is for followers, and then so is what stands on its page.
  await tell(beaPage, "people", { kind: "save_profile", expectedVersion: profileVersion, displayName: bea.name, audience: "everyone" });
  for (const text of ["First", "Second", "Third", "Fourth"]) await write(beaPage, text);
  await write(beaPage, "For members", "members");
  await write(beaPage, "For followers", "followers"); // Nobody here follows her.
  await write(beaPage, "For nobody else", "only_me");
  const forEveryone = ["Fourth", "Third", "Second", "First"];
  const open = await write(adaPage, "By Ada"), other = await write(cleoPage, "By Cleo");
  const shut = await say(beaPage, open.postId, "Below the post of Ada");
  const answer = await say(cleoPage, open.postId, "An answer to Bea", shut.commentId);
  await say(beaPage, other.postId, "Below the post of Cleo");

  // Bea's page shows three of them to Ada, and then the rest. Ada can't report from there.
  await expectSoundPage(adaPage, `/pilot/people?id=${memberId}`, bea.name);
  const part = adaPage.getByRole("region", { name: "Posts", exact: true }), cards = part.getByRole("article");
  await expect(cards).toHaveText([/For members/, /Fourth/, /Third/]);
  await press(adaPage, button(part, "Show more posts"));
  await expect(cards).toHaveText([/For members/, /Fourth/, /Third/, /Second/, /First/]);
  await expect(button(part, "Report this post")).toHaveCount(0);
  expect(texts(await list(beaPage, posts))).toEqual(["For nobody else", "For followers", "For members", ...forEveryone]);
  // A visitor gets what is for everyone, once they have said their age.
  expect(await list(visitor, posts)).toMatchObject({ status: 403, code: "age_needed" });
  await sayAge(visitor);
  expect(texts(await list(visitor, posts))).toEqual(forEveryone);
  await visitor.goto(`/pilot/people?id=${memberId}`);
  await expect(visitor.getByRole("region", { name: "Posts", exact: true }).getByRole("article")).toHaveText([/Fourth/, /Third/, /Second/]);

  // Her comments in one list are for a moderator alone: not for a visitor, another member or herself.
  expect((await list(visitor, comments)).status).toBe(401);
  for (const page of [adaPage, beaPage, moPage]) expect(await list(page, comments)).toMatchObject({ status: 404, code: "FEED_NOT_FOUND" });
  moderators.appoint(mo.handle);
  expect(texts(await list(moPage, posts))).toEqual(["For members", ...forEveryone]);
  const found = await list(moPage, comments);
  expect(texts(found)).toEqual(["Below the post of Cleo", "Below the post of Ada"]);
  expect(found.rows.map(({ postId }) => postId)).toEqual([other.postId, open.postId]);

  // Ada blocks Bea and has nothing of hers any more. What Bea wrote below Ada's post closes for everybody.
  await tell(adaPage, "safety", { kind: "block", memberId });
  expect(await list(adaPage, posts)).toMatchObject({ status: 200, rows: [] });
  for (const page of [adaPage, cleoPage, moPage, visitor]) {
    const below = await list(page, `view=comments&id=${open.postId}`);
    expect(below.rows.map(({ state }) => state)).toEqual(["gone", "shown"]);
    expect(below.rows[1]).toMatchObject({ commentId: answer.commentId, replyTo: below.rows[0].commentId });
    expect(below.rows[0].commentId).not.toBe(shut.commentId);
    // The id in its place is no comment's: it takes no answer and no report.
    if (page === visitor) continue;
    const { commentId } = below.rows[0];
    expect(await ask(page, "feed", { kind: "add_comment", postId: open.postId, replyTo: commentId, text: "To nobody." })).toMatchObject({ status: 404, answer: { code: "FEED_NOT_FOUND" } });
    expect(await ask(page, "safety", { kind: "report", item: { kind: "comment", id: commentId }, reason: "spam", note: null })).toMatchObject({ status: 404, answer: { code: "SAFETY_NOT_FOUND" } });
  }
  await cleoPage.goto(`/pilot/feed/post?id=${open.postId}`);
  await expect(cleoPage.getByText("This comment isn't shown.")).toBeVisible();
  await expect(cleoPage.getByText("Replying to a comment that isn't shown")).toBeVisible();
  expect(texts(await list(moPage, comments))).toEqual(["Below the post of Cleo"]);
  // Her own copy still has it, under its own id.
  const mine = await list(beaPage, "view=records");
  expect(mine.rows.filter(({ kind }) => kind === "comment").map(({ commentId }) => commentId)).toContain(shut.commentId);
  expect(mine.rows.filter(({ kind }) => kind === "post")).toHaveLength(7);

  // Whom she blocks finds nothing in either list, a moderator too.
  await tell(beaPage, "safety", { kind: "block", memberId: (await me(moPage)).profile.memberId });
  for (const query of [posts, comments]) expect(await list(moPage, query)).toMatchObject({ status: 200, rows: [] });
  moderators.dismiss(mo.handle);
  expect((await list(moPage, comments)).status).toBe(404);
});

/** Each run leaves three invented members, one producer, four posts, one comment, four reports, three decisions and a suspension of a day. */
test("a moderator goes from a case to what else the person wrote, and hides a post and a comment that nobody reported", async ({ openSession, moderators }) => {
  test.setTimeout(360_000);
  const tag = crypto.randomUUID().slice(0, 8), ada = newcomer(`Ada Reader ${tag}`), bea = newcomer(`Bea Spammer ${tag}`), mo = newcomer(`Mo Moderator ${tag}`);
  const adaPage = await openSession(), beaPage = await openSession(), moPage = await openSession();
  for (const [page, person] of [[adaPage, ada], [beaPage, bea], [moPage, mo]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const { tell } = teller();
  const write = async (page: Page, text: string, asPage: string | null = null) => (await tell(page, "feed", { kind: "create_post", asPage, audience: "everyone", text: `${text}. ${tag}`, wines: [], photos: null })).postId;
  const report = (item: object) => tell(adaPage, "safety", { kind: "report", item, reason: "spam", note: null });
  const producer = `Bodega Ejemplo ${tag}`, { pageId } = await tell(beaPage, "producers", { kind: "add_page", name: producer, country: "ES" });
  const { claimId } = await tell(beaPage, "producers", { kind: "claim", pageId, statement: "I make the wine here." });
  moderators.appoint(mo.handle);
  await tell(moPage, "producers", { kind: "decide_claim", claimId, accept: true, note: "An invented reason.", claimsSeen: 1 });
  const first = await write(beaPage, "Buy followers"), second = await write(beaPage, "Buy them here"), forThePage = await write(beaPage, "News of the cellar", pageId), byAda = await write(adaPage, "A quiet evening");
  const { commentId } = await tell(beaPage, "feed", { kind: "add_comment", postId: byAda, replyTo: null, text: `Buy them below. ${tag}` });
  await report({ kind: "post", id: first });
  await report({ kind: "post", id: forThePage });

  /** Decides the case that is open, and stays there. */
  const settle = async (action: string) => {
    await press(moPage, moPage.getByRole("radio", { name: action }));
    await moPage.getByLabel("Which rule was broken?").selectOption({ label: "Spam or a scam" });
    if (action === "Suspend the person") await press(moPage, moPage.getByRole("radio", { name: "1 day", exact: true }));
    await moPage.getByLabel("Why? Only moderators read this.").fill("An invented reason.");
    await press(moPage, button(moPage, action));
    await expect(moPage.getByText(`Saved: ${action.toLowerCase()}.`)).toBeVisible();
    // The case is read again after that, and takes no press in the moment when it comes.
    await expect(moPage.getByText(action === "Hide it" ? "It is hidden now." : "This person is suspended until")).toBeVisible();
  };
  const way = moPage.getByRole("link", { name: "Posts and comments by this person" });
  // Readers don't learn who wrote for the page, so its case leads nowhere.
  await moPage.goto(`/pilot/safety/desk?kind=post&id=${forThePage}`);
  await expect(moPage.getByText("What else they wrote isn’t linked here.")).toBeVisible();
  await expect(way).toHaveCount(0);

  await moPage.goto(`/pilot/safety/desk?kind=post&id=${first}`);
  await settle("Suspend the person");
  await press(moPage, way);
  await moPage.waitForURL(({ searchParams }) => searchParams.has("person"));
  const memberId = new URL(moPage.url()).searchParams.get("person")!;
  const posts = moPage.getByRole("region", { name: "Posts", exact: true }).getByRole("article"), comments = moPage.getByRole("region", { name: "Comments", exact: true }).getByRole("article");
  await expect(posts).toHaveText([/Buy them here/, /Buy followers/]);
  await expect(comments).toHaveText([/Buy them below/]);
  // With both lists on it, the page fits a small phone and has no serious access fault.
  await moPage.setViewportSize({ width: 320, height: 640 });
  expect(await moPage.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await assertNoSeriousA11yViolations(moPage, "what one person wrote, at 320 px");
  for (const trace of [producer, "News of the cellar"]) expect(await moPage.content()).not.toContain(trace);

  // A suspension takes nothing down. Each thing that has to go is reported by the moderator and then hidden.
  const stillThere = async (query: string) => (await (await adaPage.request.get(`/api/pilot/feed?${query}`)).text()).includes(`Buy them ${query.includes("comments") ? "below" : "here"}. ${tag}`);
  for (const [card, kind, id, query] of [[posts.first(), "post", second, `view=post&id=${second}`], [comments.first(), "comment", commentId, `view=comments&id=${byAda}`]] as const) {
    expect(await stillThere(query)).toBe(true);
    await moPage.goto(`/pilot/safety/desk?person=${memberId}`);
    await press(moPage, button(card, `Report this ${kind}`));
    await sheetSays(moPage, `Report this ${kind}`);
    await moPage.getByRole("radio", { name: "Spam or a scam" }).check();
    await press(moPage, button(moPage, "Send report"));
    await sheetSays(moPage, "Report sent");
    await press(moPage, moPage.getByRole("link", { name: "Open the case" }));
    await expect(moPage.getByRole("heading", { name: new RegExp(`^${kind} by .*${bea.name}`, "i") })).toBeVisible();
    expect(new URL(moPage.url()).searchParams.get("id")).toBe(id);
    await settle("Hide it");
    expect(await stillThere(query)).toBe(false);
  }
  await press(moPage, way);
  await expect(posts).toHaveText([/Buy followers/]);
  await expect(moPage.getByText("There are no comments by this person that you can read.")).toBeVisible();
  // What she wrote for the page stays, and her own page of the desk says nothing but that it is for moderators.
  expect((await readsFor(adaPage, forThePage)).text).toContain(`News of the cellar. ${tag}`);
  await beaPage.goto(`/pilot/safety/desk?person=${memberId}`);
  await expect(beaPage.getByText("Only moderators can open this.")).toBeVisible();
  await expect(beaPage.getByText("Buy followers")).toHaveCount(0);
  moderators.dismiss(mo.handle);
});
