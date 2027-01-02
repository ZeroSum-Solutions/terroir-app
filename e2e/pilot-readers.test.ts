import type { Page } from "@playwright/test";
import { newcomer, signIn, signUp } from "./newcomer";
// This `test` keeps no recordings: the journeys type passwords.
import { actionRows, test } from "./readers";
import { expectStory } from "./story-entries";
import { expect } from "./two-people";

/**
 * Who gets what, across the lanes: a visitor, a member, and a member who also works at a restaurant (items 4 and 5 of the
 * definition of done, and for item 14 who stands behind an entry in a story). `pnpm verify:phase e2e/pilot-readers.test.ts` runs it.
 * A line marked TODAY says what isn't there yet. It fails once that is there, and whoever brings it writes here what each reader gets.
 */
const originOf = (page: Page) => ({ origin: new URL(page.url()).origin });
type Me = { accountId: string; tenantId: string; profile: { memberId: string } };
const meOn = async (page: Page) => await (await page.request.get("/api/pilot/people?view=me")).json() as Me;
/** One command to one lane, past the screens: the status, the code of a refusal, and all of the answer. */
async function tell(page: Page, lane: string, me: Me, command: object): Promise<{ answer: string; sent: unknown }> {
  const got = await page.request.post(`/api/pilot/${lane}`, { headers: originOf(page), data: {
    version: 1, accountId: me.accountId, operationKey: crypto.randomUUID(), ...(lane === "storage" && { tenantId: me.tenantId }), ...(lane === "people" ? command : { command }),
  } });
  const sent = await got.json() as { code?: string };
  return { answer: got.ok() ? "200" : `${got.status()} ${sent.code}`, sent };
}
async function done<T>(page: Page, lane: string, me: Me, command: object): Promise<T> {
  const { answer, sent } = await tell(page, lane, me, command);
  expect(answer, `${lane}: ${JSON.stringify(sent)}`).toBe("200");
  return sent as T;
}
/** The same for a read. Its words are looked at too, because a page could leave out what it should never have been sent. */
async function read(page: Page, address: string): Promise<{ answer: string; words: string }> {
  const got = await page.request.get(`/api/pilot/${address}`), words = await got.text();
  return { answer: got.ok() ? "200" : `${got.status()} ${(JSON.parse(words) as { code?: string }).code ?? ""}`.trim(), words };
}
async function addWine(page: Page, me: Me, producer: string, name: string): Promise<string> {
  const wine = { producer, name, style: "red", country: "France", region: null, grapes: ["Gamay"] };
  return (await done<{ result: { wine: { wineId: string } } }>(page, "wines", me, { kind: "add_wine", wine, vintage: 2019, notThese: [] })).result.wine.wineId;
}
/** Opens a page that needs the answer about age, gives it, and is taken on to that page. */
async function sayAge(page: Page, address: string): Promise<void> {
  await page.goto(`/pilot/${address}`);
  await expect(page.getByRole("heading", { level: 1, name: "Are you 21 or older?", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Yes, I'm 21 or older" }).click();
  await page.waitForURL(({ pathname, search }) => pathname + search === `/pilot/${address}`);
}
/** What somebody who isn't signed in may send: a sign-in, its end, and a forgotten password. They may also say their age, which the map of actions leaves out, and join, which goes to `people`, one of the lanes below. */
const DOOR = ["session", "session/recovery", "session/recovery/password"];
const titled = (page: Page, name: string) => page.getByRole("heading", { level: 1, name, exact: true });

/** Each run leaves two invented members. One has a wine, a review, a post and its comment, a producer, a lesson, a club with a tasting, a bottle, a storage unit and an empty place. */
test("a visitor reads what is public once they have said their age, and writes nothing", async ({ openSession, moderators }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), tag = ada.handle.slice(-8), writer = await openSession(), visitor = await openSession(), member = await openSession();
  await signUp(member, bea);
  await signUp(writer, ada);
  await signIn(writer, ada);
  const me = await meOn(writer), producer = `Domaine Exemple ${tag}`, wine = `Cuvée Publique ${tag}`, lesson = `How to look at a glass ${tag}`, club = `Example Tasters ${tag}`, tasting = `An evening outside ${tag}`, door = "1 Example Street, the green door";
  moderators.appoint(ada.handle); // Only a moderator publishes a lesson by Terroir.
  const content = {
    title: lesson, summary: "Hold it against something white.", sections: [{ heading: "Look", text: "Tip the glass and look at the edge." }],
    sources: [{ title: "Invented notes", by: "Terroir", url: null }], wines: [] as object[],
  };
  const { lessonId } = await done<{ lessonId: string }>(writer, "learn", me, { kind: "publish", author: { kind: "terroir" }, content });
  const wineId = await addWine(writer, me, producer, wine);
  await done(writer, "reviews", me, { kind: "write_review", wineId, editionId: null, halfStars: 8, text: `Cherries. ${tag}`, audience: "everyone" });
  const { postId } = await done<{ postId: string }>(writer, "feed", me, { kind: "create_post", asPage: null, audience: "everyone", text: `Opened one tonight. ${tag}`, wines: [{ wineId, editionId: null }], photos: null });
  await done(writer, "feed", me, { kind: "add_comment", postId, replyTo: null, text: `And a second. ${tag}` });
  const { pageId } = await done<{ pageId: string }>(writer, "producers", me, { kind: "add_page", name: producer, country: "FR" });
  // The lesson names the wine last of all, and in the wine's story it still stands under the day it was published, before the wine was here.
  await done(writer, "learn", me, { kind: "revise", lessonId, expectedVersion: 1, note: "It names a wine now.", content: { ...content, wines: [{ wineId, editionId: null }] } });
  moderators.dismiss(ada.handle);
  const readsStory = async (page: Page) => {
    await page.goto(`/pilot/wines?id=${wineId}`);
    const by = `${ada.name}\\s+@${ada.handle}`, aMember = "Added by a member";
    await expectStory(page.getByRole("region", { name: "Story", exact: true }), [
      { kind: "Post", by }, { kind: "Review", by }, { kind: "Wine record, vintage 2019", by: aMember }, { kind: "Wine record", by: aMember }, { kind: "Lesson", by: "Terroir" },
    ]);
  };
  await readsStory(writer);
  const { clubId } = await done<{ clubId: string }>(writer, "clubs", me, { kind: "start_club", name: club, about: null, area: null, access: "public" });
  const { eventId } = await done<{ eventId: string }>(writer, "clubs/events", me, {
    kind: "plan_event", clubId, title: tasting, about: null, audience: "everyone", blind: false, area: null, address: door, seats: null, minutes: 120, timeZone: "Asia/Tokyo",
    startsLocal: new Date(Date.now() + 2 * 24 * 60 * 60_000).toISOString().slice(0, 16),
  });

  const open = [
    `wines?view=wine&id=${wineId}`, `wines?view=find&text=${tag}`, `reviews?view=reviews&wineId=${wineId}`, `story?view=story&wineId=${wineId}`,
    `producers?view=page&id=${pageId}`, `producers?view=of_wine&id=${wineId}`, `learn?view=lesson&id=${lessonId}`, `learn?view=lessons&wineId=${wineId}`,
    `feed?view=post&id=${postId}`, `feed?view=comments&id=${postId}`, `clubs?view=club&clubId=${clubId}`, `clubs?view=clubs&text=${tag}`,
    `clubs/events?view=event&eventId=${eventId}`, `clubs/events?view=club_events&clubId=${clubId}&when=coming`,
  ];
  const ofMembers = ["market?view=browse", "inbox?view=chats", "story?view=watched", `wines?view=mine&id=${wineId}`, "producers?view=mine", "learn?view=finished", "clubs?view=mine", "clubs/events?view=my_events&when=coming", `bottles?view=bottle&id=${wineId}`];
  const pages = [[`wines?id=${wineId}`, wine], [`producers?id=${pageId}`, producer], [`learn/lesson?id=${lessonId}`, lesson], [`clubs/club?id=${clubId}`, club], [`clubs/event?id=${eventId}`, tasting], [`feed/post?id=${postId}`, "Post"]];
  /** Every one of these has the tag of this run in it. So where it is missing, the reader got nothing. */
  const readBy = async (page: Page, addresses: string[]) => Object.fromEntries(await Promise.all(addresses.map(async (address) => {
    const { answer, words } = await read(page, address);
    return [address, `${answer}${words.includes(tag) ? ", with its words" : ""}`];
  })));
  const all = (addresses: string[], answer: string) => Object.fromEntries(addresses.map((address) => [address, answer]));
  expect(await readBy(writer, open)).toEqual(all(open, "200, with its words"));

  // Without the answer about age: nothing, and each page asks for it.
  expect(await readBy(visitor, open)).toEqual(all(open, "403 age_needed"));
  for (const [address] of pages) {
    await visitor.goto(`/pilot/${address}`);
    await expect(titled(visitor, "Are you 21 or older?")).toBeVisible();
    await expect(visitor.getByText(tag)).toHaveCount(0);
  }

  // With it: what is for everyone, and no more.
  await sayAge(visitor, pages[0][0]);
  expect(await readBy(visitor, open)).toEqual(all(open, "200, with its words"));
  for (const [address, title] of pages) {
    await visitor.goto(`/pilot/${address}`);
    await expect(titled(visitor, title)).toBeVisible();
  }
  // The last of them is the post, and its heading is there without its words.
  await expect(visitor.getByText(`Opened one tonight. ${tag}`)).toBeVisible();
  for (const address of ofMembers) expect((await read(visitor, address)).answer, address).toMatch(/^401/);
  expect((await read(visitor, `clubs?view=club&clubId=${clubId}`)).words, "who runs a club is for members").not.toContain(ada.handle);
  // Where a tasting is, exactly, is for who runs it and who comes.
  const isToldWhere = async (page: Page) => {
    const { words } = await read(page, `clubs/events?view=event&eventId=${eventId}`);
    expect(words).toContain(tasting);
    return words.includes(door);
  };
  await signIn(member, bea);
  const guest = await meOn(member);
  await readsStory(member); // The same names: who wrote it, not who reads it.
  expect([await isToldWhere(writer), await isToldWhere(visitor), await isToldWhere(member)]).toEqual([true, false, false]);
  await done(member, "clubs", guest, { kind: "join_club", clubId });
  expect(await isToldWhere(member), "not for everybody in the club").toBe(false);
  await done(member, "clubs/events", guest, { kind: "answer_event", eventId, coming: true });
  expect(await isToldWhere(member)).toBe(true);

  // One command to each lane, in the name of the member, aimed at the other one where it needs somebody. Nothing changes.
  const { people: [{ memberId }] } = await (await writer.request.get(`/api/pilot/people?view=find&handle=${bea.handle}`)).json() as { people: { memberId: string }[] };
  const { bottleId, locationId: placeId } = await putAway(writer, producer, wine);
  const id = crypto.randomUUID(), text = "Not theirs.";
  const commands: Record<string, object> = {
    wines: { kind: "add_vintage", wineId, vintage: 2001 }, reviews: { kind: "write_review", wineId, editionId: null, halfStars: 2, text, audience: "everyone" },
    story: { kind: "watch", wineId }, feed: { kind: "add_comment", postId, replyTo: null, text }, producers: { kind: "add_page", name: `${producer} et Filles`, country: "FR" },
    learn: { kind: "finish", lessonId, version: 1 }, inbox: { kind: "send", to: { kind: "member", memberId, from: me.profile.memberId }, text, wine: null, photos: [] },
    storage: { kind: "create_unit", name: "Rack by the door", look: "rack", placeId, photo: null, rows: [{ columns: 6, holds: 1, pile: false, missing: [], height: 10 }] },
    people: { kind: "follow", memberId }, safety: { kind: "block", memberId },
    bottles: { kind: "open", bottleId, expectedVersion: 0, preservation: "none" }, "clubs/events": { kind: "answer_event", eventId, coming: true }, clubs: { kind: "close_club", clubId },
    // These two name something that isn't there.
    market: { kind: "enquire", listingId: id, words: text }, media: { kind: "delete", mediaId: id },
  };
  const lanes = Object.keys(commands), sendAll = async (page: Page) => {
    const answers: Record<string, string> = {};
    for (const lane of lanes) answers[lane] = (await tell(page, lane, me, commands[lane])).answer;
    return answers;
  };
  const kept = [
    ...open, "collection", "story?view=watched", "learn?view=finished", "clubs?view=mine", "clubs/events?view=my_events&when=coming", `producers?view=directory&name=${encodeURIComponent(producer)}`, "inbox?view=chats",
    `storage?view=units&tenantId=${me.tenantId}`, `bottles?view=bottle&id=${bottleId}`, "people?view=following", "safety?view=blocks",
  ];
  const asItIs = async () => {
    const got = await Promise.all(kept.map((address) => read(writer, address)));
    expect(got.map(({ answer }) => answer)).toEqual(kept.map(() => "200"));
    return got.map(({ words }) => words);
  };
  const before = await asItIs();
  expect(await sendAll(visitor)).toEqual(all(lanes, "401 SETUP_AUTH_REQUIRED"));
  // Everything else that the map of actions names, and its own test fails when a route isn't in it. Each asks for the session first, or right
  // after the shape of what it got, so a new one may need a whole command here, as `account/password` does. Anything but a 401 fails.
  const sendTo = async (page: Page, method: string, route: string, data: object) => (await page.request.fetch(`/api/pilot/${route}`, { method, headers: originOf(page), data })).status();
  const others = actionRows.map(({ handler, method }) => ({ method, route: /^src\/app\/api\/pilot\/(.+)\/route\.ts$/.exec(handler)![1].replace("[id]", id) }))
    .filter(({ route }) => !lanes.includes(route) && !DOOR.includes(route));
  expect(others.map(({ route }) => route)).toEqual(expect.arrayContaining(["collection", "collection/photo", "label", "receiving", "count", "service", "setup"]));
  const shelf = { version: 1, ...await recovery(writer), operationKey: crypto.randomUUID(), command: { version: 1, kind: "location", name: "Not theirs", parentLocationId: null, locationKind: "personal_cellar" } };
  const wanted = crypto.randomUUID(), whole: Record<string, object> = { collection: shelf, "account/password": { accountId: me.accountId, currentPassword: id, newPassword: wanted, confirmation: wanted } };
  for (const { method, route } of others) expect(await sendTo(visitor, method, route, whole[route] ?? { ...shelf, accountId: me.accountId, requestKey: crypto.randomUUID() }), `${method} ${route}`).toBe(401);
  expect(await asItIs()).toEqual(before);
  expect(await sendTo(writer, "POST", "collection", shelf)).toBe(200);
  // The member's own are taken, so only the missing session refused them, and it is asked for before anything they name.
  expect(await sendAll(writer)).toEqual({ ...all(lanes, "200"), market: "404 MARKET_NOT_FOUND", media: "404 MEDIA_NOT_FOUND" });
});

const PLACE = "Under the stairs", SAID = { sourceRef: "Read off the label at home", consent: true, consentVersion: "collection-v1" };
/** Who sends a command to a collection, and to which one. */
const recovery = async (page: Page) => await (await page.request.get("/api/pilot/collection?view=recovery-access")).json() as { actorUserId: string; scope: object };
async function collect<T>(page: Page, command: object): Promise<T> {
  const sent = await page.request.post("/api/pilot/collection", { headers: originOf(page), data: { version: 1, ...await recovery(page), operationKey: crypto.randomUUID(), command: { version: 1, ...command } } });
  expect(sent.status(), await sent.text()).toBe(200);
  return (await sent.json() as { receipt: T }).receipt;
}
/** One bottle in a place of their own, under the name they give it. */
async function putAway(page: Page, producerName: string, wineName: string): Promise<{ packageId: string; locationId: string; bottleId: string }> {
  const { packageId } = await collect<{ packageId: string }>(page, { kind: "identity", producerName, wineName, vintageKind: "year", vintageYear: 2019, volumeMl: 750, rights: "owner-created", ...SAID });
  const { locationId } = await collect<{ locationId: string }>(page, { kind: "location", name: PLACE, parentLocationId: null, locationKind: "personal_cellar" });
  const { bottleIds: [bottleId] } = await collect<{ bottleIds: string[] }>(page, { kind: "add", packageId, packageCount: 1, locationId, ...SAID });
  return { packageId, locationId, bottleId };
}
/** Nothing on a page takes a press for a moment after what is around it changed. */
async function press(page: Page, name: string | RegExp): Promise<void> {
  const button = page.getByRole("button", { name, exact: true });
  await expect(button).toBeEnabled();
  await page.waitForTimeout(500);
  await button.click();
}

/** Each run leaves two invented members, one wine, one bottle and one listing. */
test("one wine's page gives its owner, who also works at a restaurant, another member and a visitor each their part", async ({ openSession, employ }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), bea = newcomer("Bea Example"), tag = ada.handle.slice(-8);
  const owner = await openSession(), member = await openSession(), visitor = await openSession();
  for (const [page, person] of [[owner, ada], [member, bea]] as const) {
    await signUp(page, person);
    await signIn(page, person);
  }
  const me = await meOn(owner), producer = `Domaine Exemple ${tag}`, wine = `Cuvée Partagée ${tag}`, atHome = `My own words ${tag}`;
  const wineId = await addWine(owner, me, producer, wine), address = `wines?id=${wineId}`;

  // The same wine four times. First the owner's bottle, under the name they gave it.
  const { packageId, bottleId } = await putAway(owner, producer, atHome);
  await done(owner, "wines", me, { kind: "link", owner: { tenantId: me.tenantId, venueId: null }, packageId, wineId });
  // Then the wine of the restaurant where they work, which has another name there.
  employ(me.accountId);
  await owner.goto(`/pilot/${address}`);
  await press(owner, "Link another wine");
  await press(owner, /^This one: Foucault, Clos Rougeard, 2019, /);
  await expect(owner.getByText("Linked. Only people who can already see that wine see the link.")).toBeVisible();
  // Then a listing of the bottle.
  const { body: { wine: named } } = JSON.parse((await read(owner, `market?view=bottle&id=${bottleId}`)).words) as { body: { wine: { wineId: string; editionId: string } } };
  expect(named.wineId).toBe(wineId);
  const { listingId } = await done<{ listingId: string }>(owner, "market", me, { kind: "create_listing", bottleId, wine: { wineId, editionId: named.editionId }, price: { amountMinor: "4000", currency: "EUR" }, note: null, historyIds: [] });
  // And a post, which all three see.
  const about = `About this one. ${tag}`;
  await done(owner, "feed", me, { kind: "create_post", asPage: null, audience: "everyone", text: about, wines: [{ wineId, editionId: null }], photos: null });

  await owner.reload();
  await expect(titled(owner, wine)).toBeVisible();
  const theirs = owner.getByRole("button", { name: /^Remove link: Foucault, Clos Rougeard, 2019, / });
  await expect(owner.getByRole("button", { name: `Remove link: ${producer}, ${atHome}, 2019, Your own cellar, 750 ml`, exact: true })).toBeVisible();
  await expect(theirs).toHaveAccessibleName(/, Q Fresh Venue A1 .+, 750 ml$/);
  await expect(owner.getByRole("region", { name: "Your bottles" }).getByText(PLACE)).toBeVisible();
  await expect(owner.getByRole("region", { name: "Offered by members" }).getByText("EUR 40.00")).toBeVisible();
  await expect(owner.getByRole("region", { name: "Posts" }).getByText(about)).toBeVisible();

  const venue = (await theirs.getAttribute("aria-label") ?? "").split(", ").at(-2)!, secrets = [venue, atHome, PLACE, bottleId, packageId];
  await member.goto(`/pilot/${address}`);
  await expect(member.getByRole("region", { name: "Offered by members" }).getByText("EUR 40.00")).toBeVisible();
  await sayAge(visitor, address);
  const parts = [`wines?view=wine&id=${wineId}`, `wines?view=mine&id=${wineId}`, `bottles?view=wine&wineId=${wineId}`, `market?view=browse&wineId=${wineId}`, `feed?view=wine&id=${wineId}`, `story?view=story&wineId=${wineId}`];
  const answers = async (page: Page) => Promise.all(parts.map((part) => read(page, part)));
  for (const [page, expected, hidden] of [
    [member, ["200", "200", "200", "200", "200", "200"], secrets],
    [visitor, ["200", "401 SETUP_AUTH_REQUIRED", "401 SETUP_AUTH_REQUIRED", "401 SETUP_AUTH_REQUIRED", "200", "200"], [...secrets, listingId]],
  ] as const) {
    await expect(titled(page, wine)).toBeVisible();
    const got = await answers(page);
    expect(got.map(({ answer }) => answer)).toEqual(expected);
    await expect(page.getByRole("region", { name: "Posts" }).getByText(about)).toBeVisible();
    for (const secret of hidden) {
      await expect(page.getByText(secret)).toHaveCount(0);
      expect(got.filter(({ words }) => words.includes(secret)), secret).toEqual([]);
    }
    await expect(page.getByRole("region", { name: "Your bottles" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Remove link: / })).toHaveCount(0);
  }
  await expect(visitor.getByRole("region", { name: "Offered by members" })).toHaveCount(0);
  await expect(visitor.getByText("EUR 40.00")).toHaveCount(0);
});

/** The shared shell's part for every reader (src/app/pilot/shell/keep-place.tsx). Each run leaves one invented member, one wine and its posts. */
test("a reader comes back to the place where they left a long page, and a page they open anew starts at its top", async ({ openSession }) => {
  test.setTimeout(300_000);
  const ada = newcomer("Ada Example"), writer = await openSession(), visitor = await openSession();
  await signUp(writer, ada);
  await signIn(writer, ada);
  const me = await meOn(writer), tag = ada.handle.slice(-8), wine = `Cuvée Longue ${tag}`, wineId = await addWine(writer, me, `Domaine Exemple ${tag}`, wine);
  for (let glass = 1; glass <= 5; glass += 1) {
    await done(writer, "feed", me, { kind: "create_post", asPage: null, audience: "everyone", text: `Glass ${glass}. ${tag}`, wines: [{ wineId, editionId: null }], photos: null });
  }
  await visitor.setViewportSize({ width: 390, height: 500 });
  await sayAge(visitor, `wines?id=${wineId}`);
  const posts = visitor.getByRole("region", { name: "Posts" }), top = () => visitor.evaluate(() => Math.round(window.scrollY));
  const linkTo = (glass: number) => posts.getByRole("article").filter({ hasText: `Glass ${glass}. ${tag}` }).getByRole("link", { name: /^Open post/ });
  /** Until the page has stood still for a while: what comes in late could still move the reader. */
  const settled = async () => {
    await expect(titled(visitor, wine)).toBeVisible();
    await expect(linkTo(3)).toBeVisible();
    await visitor.waitForTimeout(1_000);
  };
  /** Where the reader stands: the window, and the link that they press on the screen. */
  const placeOf = async (glass: number) => {
    await linkTo(glass).scrollIntoViewIfNeeded();
    return { top: await top(), link: (await linkTo(glass).boundingBox())!.y };
  };
  const open = async (glass: number) => {
    await linkTo(glass).click();
    await visitor.waitForURL(({ pathname }) => pathname === "/pilot/feed/post");
    await expect(visitor.getByText(`Glass ${glass}. ${tag}`)).toBeVisible();
    expect(await top(), "a page that is opened starts at its top").toBe(0);
  };
  const isBack = async (glass: number, left: { top: number; link: number }, way: string) => {
    await settled();
    expect(Math.abs(await top() - left.top), `${way}: ${await top()} for ${left.top}`).toBeLessThanOrEqual(2);
    expect(Math.abs((await linkTo(glass).boundingBox())!.y - left.link), way).toBeLessThanOrEqual(2);
  };
  await settled();
  const left = await placeOf(3);
  expect(left.top).toBeGreaterThan(1_000);
  await open(3);
  await visitor.goBack();
  await isBack(3, left, "Back");
  await visitor.reload();
  await isBack(3, left, "a reload");
  await visitor.goto("/login");
  await visitor.goBack();
  await isBack(3, left, "Back from a page that the browser loaded anew");

  // The same page by a link is a new visit to it. The two before it keep their places.
  await open(3);
  await visitor.getByRole("main").getByRole("link", { name: wine }).click();
  await visitor.waitForURL(({ pathname }) => pathname === "/pilot/wines");
  await settled();
  expect(await top(), "the same page, opened anew").toBe(0);
  await visitor.goBack();
  await visitor.waitForURL(({ pathname }) => pathname === "/pilot/feed/post");
  await visitor.goBack();
  await isBack(3, left, "Back twice");

  // From one post to the next, and each time the reader is where they were last.
  await open(3);
  await visitor.goBack();
  await expect(linkTo(3)).toBeVisible();
  const next = await placeOf(5);
  expect(left.top - next.top).toBeGreaterThan(100);
  await open(5);
  await visitor.goBack();
  await isBack(5, next, "Back from the next post");

  // On a slow line the page comes in parts. What stands above the posts comes last, and the reader is at their place once it is there.
  await open(5);
  await visitor.route("**/api/pilot/**", async (route) => {
    await new Promise((later) => { setTimeout(later, route.request().url().includes("/feed?") ? 700 : 1_400); });
    await route.continue();
  });
  await visitor.goBack();
  await isBack(5, next, "Back on a slow line");

  // When the page can't be read again, the reader sees what it says, and no empty screen.
  await open(5);
  await visitor.route("**/api/pilot/**", (route) => route.abort());
  await visitor.goBack();
  await expect(visitor.getByRole("button", { name: "Try again" }).first()).toBeInViewport({ timeout: 3_000 });
});
