import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FEED_REFUSALS } from "@/domains/pilot/feed/port";
import { cleanup, click, mount } from "@/test/render";
import type { PhotoPickerProps } from "../media/photo-picker";
import type { ChosenWine, WineChoiceWords } from "../inbox/wine-choice";
import { backToTab, button, later, member, said, server, sessionChanged, visible } from "../people/people.test-helper";
import { addComment, addPost, feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import FeedPage from "./page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
/** The sheet that finds a wine has tests of its own. Here a test chooses for it. */
const choice = vi.hoisted(() => ({ props: null as { onChoose: (wine: ChosenWine) => void; words: WineChoiceWords; opener: { current: HTMLButtonElement | null } } | null }));
vi.mock("../inbox/wine-choice", () => ({ WineChoice: (props: NonNullable<typeof choice.props>) => { Object.assign(choice, { props }); return createElement("dialog", { open: true }); } }));
const picker = vi.hoisted(() => ({ props: null as PhotoPickerProps | null }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: (props: PhotoPickerProps) => { Object.assign(picker, { props }); return null; } }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); away.replace.mockClear(); Object.assign(picker, { props: null }); });

async function open(prepare?: (ada: ReturnType<typeof named>) => void | Promise<void>) {
  const ada = named(await member("ada", "Ada"), "Ada");
  await prepare?.(ada);
  server.account = ada.account;
  return { ada, page: await mount(FeedPage()) };
}
/** The same, with the form for a new post open. */
async function write() {
  const opened = await open();
  await click(button(opened.page, "Write a post"));
  return opened;
}
const cards = (page: Element) => [...page.querySelectorAll("article")].map((one) => one.textContent ?? "");
const words = (page: Element) => page.querySelector("textarea")!;
const form = (page: Element) => page.querySelector("form")!;
const choose = (page: Element, level: string) => click(page.querySelector(`input[value="${level}"]`)!);
const pick = (photos: Parameters<PhotoPickerProps["onChange"]>[0]) => act(async () => picker.props!.onChange(photos));
const keys = () => feed.sent.map((one) => one.operationKey);

describe("who gets the feed", () => {
  const visit = async () => {
    const bo = named(await member("bo_example", "Bo"), "Bo");
    addPost(bo, "For members"); addPost(bo, "For everyone", { audience: "everyone" });
    return mount(FeedPage());
  };
  it("gives a visitor what is for everyone, with the way in and nothing to write with", async () => {
    const page = await visit();
    expect(cards(page)).toHaveLength(1);
    expect(cards(page)[0]).toContain("For everyone");
    expect(visible(page)).toContain("Sign in to read what is shared with members");
    expect(page.querySelectorAll("button, form")).toHaveLength(0);
  });
  it("gives the same to somebody who hasn't joined, and asks them to join", async () => {
    server.account = await server.world.addAccount({ email: "new@example.test" });
    const page = await visit();
    expect(cards(page)).toHaveLength(1);
    expect(visible(page)).toContain("Join with this account to read what is shared with members");
    expect(page.querySelectorAll("button, form")).toHaveLength(0);
  });
  it("shows a visitor the way in alone while posts aren't open to them", async () => {
    feed.visitors = "closed";
    const page = await visit();
    expect(page.querySelectorAll("h2")).toHaveLength(1);
    expect(visible(page)).toContain("You're signed out");
  });
  it("opens the age page for a visitor who didn't answer yet, and comes back here", async () => {
    feed.visitors = "age";
    history.replaceState(null, "", "/pilot/feed");
    const page = await visit();
    expect(away.replace.mock.calls).toEqual([["/pilot/age?next=%2Fpilot%2Ffeed"]]);
    expect(said(page)).toEqual(["Loading…"]);
  });
  it("lets a visitor try again when it couldn't be read", async () => {
    feed.nextRead = ["offline"];
    const page = await visit();
    expect(said(page)).toHaveLength(1);
    await click(button(page, "Try again"));
    expect(cards(page)).toHaveLength(1);
  });
});

describe("reading", () => {
  it("shows each post with who reads it, its comments and the way to its page", async () => {
    let id = "";
    const { page } = await open(async (ada) => {
      const bo = named(await member("bo_example", "Bo"), "Bo"), post = addPost(bo, "A cold morning\nin the rows", { audience: "followers" });
      addComment(post, ada, "Yes"); id = post.id;
      addPost(ada, "Mine", { audience: "only_me" });
    });
    expect(cards(page)).toHaveLength(2);
    expect(cards(page)[0]).toContain("Ada (you)");
    expect(cards(page)[0]).toContain("Only you see this.");
    expect(cards(page)[1]).toMatch(/Bo.*Shared with followers\..*A cold morning\nin the rows.*Open post \(1 comment\)/u);
    expect([...page.querySelectorAll("article a")].at(-1)!.getAttribute("href")).toBe(`/pilot/feed/post?id=${id}`);
  });
  it("shows the first photo, and says how many more there are", async () => {
    const photo = () => ({ mediaId: uuid(), description: "A vineyard", width: 40, height: 30 });
    const { page } = await open((ada) => { addPost(ada, null, { photos: [photo(), photo(), photo()] }); });
    expect(page.querySelectorAll("article img")).toHaveLength(1);
    expect(cards(page)[0]).toContain("2 more photos in the post.");
  });
  it("names the first wines with the way to each, and how many more there are", async () => {
    const wine = (name: string, more = {}) => ({ wineId: uuid(), editionId: null, producer: "Clos Exemple", name, vintage: null, style: null, ...more });
    const edition = uuid(), wines = [wine("Uno", { editionId: edition, vintage: 2019 }), wine("Dos"), wine("Tres"), wine("Cuatro")];
    const { page } = await open((ada) => { addPost(ada, null, { wines }); });
    const links = [...page.querySelectorAll('ol[aria-label="Wines in this post"] a')];
    expect(links.map((one) => one.textContent)).toEqual(["Clos Exemple, Uno, 2019", "Clos Exemple, Dos", "Clos Exemple, Tres"]);
    expect(links.slice(0, 2).map((one) => one.getAttribute("href"))).toEqual([`/pilot/wines?id=${wines[0].wineId}&edition=${edition}`, `/pilot/wines?id=${wines[1].wineId}`]);
    expect(cards(page)[0]).toContain("1 more wine in the post.");
    expect(cards(page)[0]).not.toContain("isn't here any more");
  });
  it("says when all that a post showed is gone", async () => {
    expect(cards((await open((ada) => { addPost(ada, null); })).page)[0]).toContain("What this post showed isn't here any more.");
  });
  it("names a producer's page as the author, with the way to it, and not who wrote it", async () => {
    const pageId = uuid(), { page } = await open((ada) => { addPost(ada, "We start picking on Monday", { page: { pageId, name: "Clos Exemple" } }); });
    expect(page.querySelector("article")!.getAttribute("aria-label")).toBe("Post by Clos Exemple");
    expect(page.querySelector("article a")!.getAttribute("href")).toBe(`/pilot/producers?id=${pageId}`);
    expect(cards(page)[0]).not.toContain("Ada");
  });
  it("says when there is nothing", async () => {
    expect(visible((await open()).page)).toContain("There is nothing to read yet.");
  });
  it("opens earlier posts, and keeps them open after a return to the tab, without what is gone", async () => {
    feed.page = 2;
    const { page } = await open((ada) => { feed.page = 2; for (const text of ["one", "two", "three"]) addPost(ada, text); });
    expect(cards(page)).toHaveLength(2);
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toHaveLength(3);
    expect(button(page, "Show earlier posts")).toBeUndefined();
    feed.posts[1].deleted = true;
    await backToTab();
    expect(cards(page).join()).not.toContain("two");
    expect(cards(page)).toHaveLength(2);
  });
  it("keeps the list when a further page fails, and reads it all again", async () => {
    const { page } = await open((ada) => { feed.page = 2; for (const text of ["one", "two", "three"]) addPost(ada, text); });
    feed.nextRead = ["offline"];
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toHaveLength(2);
    expect(said(page)).toHaveLength(1);
    await click(button(page, "Try again"));
    expect(cards(page)).toHaveLength(3);
    expect(said(page)).toEqual([]);
  });
});

describe("a further page", () => {
  const three = (ada: ReturnType<typeof named>) => { feed.page = 2; for (const text of ["one", "two", "three"]) addPost(ada, text); };
  it("goes behind what is on screen, also when there are new posts above it, and takes the focus there", async () => {
    const { ada, page } = await open(three);
    addPost(ada, "four");
    await click(button(page, "Show earlier posts"));
    expect(cards(page).map((one) => /one|two|three|four/u.exec(one)?.[0])).toEqual(["three", "two", "one"]);
    expect(document.activeElement).toBe([...page.querySelectorAll("article")][2].closest("li"));
  });
  it("never puts back what a refresh just took away", async () => {
    const { page } = await open(three), wait = later();
    feed.nextRead = [wait.wait];
    await backToTab();
    feed.posts[0].deleted = true;
    await click(button(page, "Show earlier posts"));
    await wait.release();
    expect(cards(page).join()).not.toContain("three");
    expect(cards(page)).toHaveLength(2);
  });
  it("asks once for two presses in the same moment", async () => {
    const { page } = await open(three), before = feed.reads.length, more = button(page, "Show earlier posts")!;
    await act(async () => { more.click(); more.click(); });
    expect(feed.reads).toHaveLength(before + 1);
    expect(cards(page)).toHaveLength(3);
  });
  it("asks once for two presses while the list is read again", async () => {
    const { page } = await open(three), wait = later(), more = button(page, "Show earlier posts")!;
    feed.nextRead = [wait.wait];
    await backToTab();
    const before = feed.reads.length;
    await act(async () => { more.click(); more.click(); });
    await wait.release();
    expect(feed.reads).toHaveLength(before + 2);
    expect(cards(page)).toHaveLength(3);
  });
  it("gives the focus to the list when there is no further row", async () => {
    const { page } = await open(three);
    feed.posts[2].deleted = true;
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toHaveLength(2);
    expect(document.activeElement).toBe(page.querySelector('ul[aria-label="Latest posts"]'));
  });
  it("starts from the top when the place to go on from is gone", async () => {
    const { page } = await open(three);
    feed.nextRead = ["FEED_REQUEST_INVALID"];
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toHaveLength(3);
    expect(said(page)).toEqual([]);
  });
});
it("keeps nothing on screen once the answer is that a visitor asks", async () => {
  const { page } = await open((ada) => { addPost(ada, "Private words"); });
  feed.nextRead = ["SAFETY_NOT_OPEN"];
  server.account = null;
  await backToTab();
  expect(visible(page)).not.toContain("Private words");
});

describe("the wines of a new post", () => {
  const one = { wineId: uuid(), editionId: null, words: "Clos Exemple, Uno" }, two = { ...one, editionId: uuid(), words: "Clos Exemple, Uno, 2019" }, three = { wineId: uuid(), editionId: null, words: "Clos Exemple, Tres" };
  const add = async (page: Element, wine: ChosenWine) => {
    await click([...page.querySelectorAll("button")].find((each) => /^Add an?(?:other)? wine$/u.test(each.textContent ?? ""))!);
    await act(async () => choice.props!.onChoose(wine));
  };
  const chosen = (page: Element) => [...page.querySelectorAll('section[aria-label="Wines in your post"] li > span:first-child')].map((each) => each.textContent);
  const labelled = (page: Element, label: string) => page.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

  it("sends them in the writer's own order, also without any words", async () => {
    const { page } = await write();
    for (const wine of [one, two, three]) await add(page, wine);
    expect(page.querySelector("dialog")).toBeNull();
    await click(labelled(page, `Move ${three.words} up`));
    expect(chosen(page)).toEqual([one.words, three.words, two.words]);
    await click(labelled(page, `Take out ${one.words}`));
    expect(labelled(page, `Move ${three.words} up`)).toBeNull();
    await choose(page, "members");
    await submit(form(page));
    const picked = [three, two].map(({ wineId, editionId }) => ({ wineId, editionId }));
    expect(feed.sent.map((each) => each.command)).toEqual([{ kind: "create_post", asPage: null, audience: "members", text: null, wines: picked, photos: null }]);
    expect(page.querySelectorAll("article ol a")).toHaveLength(2);
  });
  it("takes a wine once, and says so", async () => {
    const { page } = await write();
    await add(page, one); await add(page, one);
    expect(chosen(page)).toEqual([one.words]);
    expect(said(page)).toEqual(["Clos Exemple, Uno is in your post already."]);
    await add(page, two);
    expect(chosen(page)).toEqual([one.words, two.words]);
    expect(said(page)).toEqual(["Clos Exemple, Uno, 2019 is in your post now."]);
  });
  it("offers no more than a post can hold", async () => {
    const { page } = await write();
    for (let n = 0; n < 11; n += 1) await add(page, { ...one, wineId: uuid(), words: `Wine ${n}` });
    button(page, "Add another wine").focus();
    await add(page, { ...one, wineId: uuid(), words: "Wine 11" });
    expect(button(page, "Add another wine")).toBeUndefined();
    // The button that the sheet gave the focus back to went in the same draw.
    expect(document.activeElement?.textContent).toBe("A post can name 12 wines. Take one out to add another.");
    await click(labelled(page, "Take out Wine 4"));
    expect(button(page, "Add another wine")).toBeTruthy();
  });
  it("keeps the focus close to a button that goes", async () => {
    const { page } = await write();
    for (const wine of [one, two]) await add(page, wine);
    for (const label of [`Move ${two.words} up`, `Take out ${two.words}`]) { labelled(page, label).focus(); await click(labelled(page, label)); expect(page.querySelector("ol")!.contains(document.activeElement)).toBe(true); }
    labelled(page, `Take out ${one.words}`).focus();
    await click(labelled(page, `Take out ${one.words}`));
    expect(document.activeElement).toBe(page.querySelector('section[aria-label="Wines in your post"]'));
  });
  it("keeps the form as it is when a wine is gone, and warns that the form isn't kept", async () => {
    const { page } = await write();
    await click(button(page, "Add a wine"));
    expect(choice.props!.opener.current).toBe(button(page, "Add a wine"));
    expect(choice.props!.words.leaving).toBeUndefined();
    await act(async () => choice.props!.onChoose(one));
    await click(button(page, "Add another wine"));
    expect(choice.props!.words.leaving).toContain("isn't kept");
    await act(async () => choice.props!.onChoose(three));
    await choose(page, "members");
    feed.next = ["FEED_WINE_NOT_FOUND"];
    await submit(form(page));
    expect(said(page)).toEqual([FEED_REFUSALS.FEED_WINE_NOT_FOUND.message]);
    await click(labelled(page, `Take out ${one.words}`));
    expect(said(page).join()).not.toContain("can't be found");
    await submit(form(page));
    expect(cards(page)).toHaveLength(1);
  });
});

describe("writing a post", () => {
  it("sends the trimmed words to the chosen readers, puts the form away and shows the post", async () => {
    const { page } = await write();
    await type(words(page), "  A\tcold morning \n");
    await choose(page, "members");
    await submit(form(page));
    expect(feed.sent.map((one) => one.command)).toEqual([{ kind: "create_post", asPage: null, audience: "members", text: "A cold morning", wines: [], photos: null }]);
    expect(cards(page)[0]).toContain("A cold morning");
    expect(page.querySelector("form")).toBeNull();
    expect(said(page)).toEqual(["Your post is shared."]);
    expect(document.activeElement!.textContent).toBe("Your post is shared.");
    await click(button(page, "Write a post"));
    expect([words(page).value, page.querySelector("input:checked"), said(page)]).toEqual(["", null, []]);
  });
  it("keeps the form away until it is asked for, and puts it away only while it is empty", async () => {
    const { page } = await open();
    expect(page.querySelector("form")).toBeNull();
    await click(button(page, "Write a post"));
    expect(document.activeElement).toBe(words(page));
    const names = () => [...page.querySelectorAll("button")].map((one) => one.textContent);
    await type(words(page), "Hello");
    expect(names()).not.toContain("Not now");
    await type(words(page), "");
    await click(button(page, "Not now"));
    expect(page.querySelector("form")).toBeNull();
    expect(document.activeElement).toBe(button(page, "Write a post"));
  });
  it("sends photos without words", async () => {
    const { page } = await write(), photos = { photos: [{ mediaId: uuid(), description: null }], shown: [] };
    await pick(photos);
    await choose(page, "only_me");
    await submit(form(page));
    expect(feed.sent[0].command).toMatchObject({ text: null, photos });
  });
  it("sends nothing that is empty, without readers, with an unfinished photo or with unstorable words", async () => {
    const { page } = await write();
    await submit(form(page));
    expect(said(page)).toEqual(["Write something, or add a wine or a photo."]);
    expect(document.activeElement).toBe(words(page));
    await type(words(page), "Hello");
    await submit(form(page));
    expect(said(page)).toEqual(["Choose who can read it."]);
    expect(document.activeElement).toBe(page.querySelector('input[type="radio"]'));
    await choose(page, "members");
    await pick(null);
    await submit(form(page));
    expect(said(page)).toEqual(["Wait for your photos, or take out the ones that can't be sent."]);
    await pick({ photos: [], shown: [] });
    await type(words(page), "Hel\u0007lo");
    await submit(form(page));
    expect(said(page)).toEqual(["Some characters here can't be saved. Type the words again."]);
    expect(feed.sent).toEqual([]);
  });
  it.each(["works", "is full"])("keeps everything as it was sent after a lost answer, and never posts it twice: the tab's storage %s", async (how) => {
    if (how === "is full") vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("full", "QuotaExceededError"); });
    const { page } = await write(), photo = { mediaId: uuid(), description: "A vineyard" };
    await pick({ photos: [photo], shown: [] });
    await type(words(page), "Hello"); await choose(page, "members");
    feed.next = ["lost"];
    await submit(form(page));
    expect(said(page)[0]).toContain("we don't know if this was saved");
    expect(words(page).readOnly).toBe(true);
    expect(picker.props!.disabled).toBe(true);
    await click(button(page, "Try again"));
    expect(new Set(keys()).size).toBe(1);
    expect(keys()).toHaveLength(2);
    expect(feed.posts.map((post) => post.photos)).toEqual([[{ ...photo, width: 40, height: 30 }]]);
    expect(cards(page)).toHaveLength(1);
    expect(page.querySelector("form")).toBeNull();
  });
  it("lets the person change it after a lost answer, as another post", async () => {
    const { page } = await write();
    await type(words(page), "Hello"); await choose(page, "members");
    feed.next = ["lost"];
    await submit(form(page));
    expect(visible(page)).toContain("the first try may still have been saved");
    await click(button(page, "Change it"));
    await type(words(page), "Hello there");
    await submit(form(page));
    expect(new Set(keys()).size).toBe(2);
    expect(cards(page)).toHaveLength(2);
  });
  it("keeps the words and the photos when the post is refused, and says why", async () => {
    const { page } = await write(), photos = { photos: [{ mediaId: uuid(), description: null }], shown: [] };
    await pick(photos);
    await type(words(page), "Hello"); await choose(page, "members");
    feed.next = ["PEOPLE_CONSENT_NEEDED"];
    await submit(form(page));
    expect(words(page).value).toBe("Hello");
    expect(words(page).readOnly).toBe(false);
    expect([...page.querySelectorAll("a")].map((one) => one.textContent)).toContain("Answer on Your profile");
    expect(document.activeElement!.textContent).toContain("Post");
    await submit(form(page));
    expect(feed.sent[1].command).toMatchObject({ text: "Hello", photos });
  });
  it("sends one post for two presses in the same moment", async () => {
    const { page } = await write(), wait = later();
    await type(words(page), "Hello"); await choose(page, "members");
    feed.next = [wait.wait];
    const press = () => form(page).dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await act(async () => { press(); press(); });
    expect(feed.sent).toHaveLength(1);
    await wait.release();
    expect(cards(page)).toHaveLength(1);
  });
  it("holds someone who would leave their words behind, and lets them go once it is posted", async () => {
    const { page } = await write();
    const leave = async () => { const event = new Event("terroir:workspace-navigation", { cancelable: true }); await act(async () => { window.dispatchEvent(event); }); return !event.defaultPrevented; };
    expect(await leave()).toBe(true);
    await type(words(page), "Hello");
    expect(await leave()).toBe(false);
    expect(visible(page)).toContain("Your post isn't shared yet.");
    await choose(page, "members");
    feed.next = ["lost"];
    await submit(form(page));
    expect(await leave()).toBe(false);
    expect(visible(page)).toContain("We don't know yet if your post is shared.");
    await click(button(page, "Try again"));
    expect(await leave()).toBe(true);
  });
  it("shows the next person nothing of the one before", async () => {
    const { page } = await write();
    await type(words(page), "Private words");
    const bo = await member("bo_example", "Bo");
    server.account = bo.account;
    await sessionChanged();
    expect(page.querySelector("form")).toBeNull();
    await click(button(page, "Write a post"));
    expect(words(page).value).toBe("");
  });
});
