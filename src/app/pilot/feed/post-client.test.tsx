import { act, createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, later, member, said, server, sessionChanged, visible } from "../people/people.test-helper";
import type { BlockButtonProps } from "../safety/block-button";
import type { ReportButtonProps } from "../safety/report-button";
import { addComment, addPost, feed, installFeedServer, named, submit, type, uuid } from "./feed.test-helper";
import PostPage from "./post/page";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const away = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => away }));
/** What the two buttons of Safety were last given for each item or person. */
const given = vi.hoisted(() => ({ reports: [] as string[], blocks: new Map<string, unknown>() }));
vi.mock("../safety/block-button", () => ({ BlockButton: (props: BlockButtonProps) => { given.blocks.set(props.memberId, props); return createElement("button", { "data-block": props.memberId }); } }));
vi.mock("../safety/report-button", () => ({ ReportButton: ({ item }: ReportButtonProps) => createElement("button", { "data-report": `${item.kind} ${item.id}` }) }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); away.replace.mockClear(); given.blocks.clear(); });

const show = async (id?: string | string[]) => mount(await PostPage({ searchParams: Promise.resolve({ id }) }));
/** Ada looks at a post by Bo with a comment by each of them, or at her own post when `mine`. */
async function open({ mine = false, audience = "members" as const }: { mine?: boolean; audience?: "everyone" | "members" } = {}) {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo");
  const post = addPost(mine ? ada : bo, "A cold morning", { audience }), first = addComment(post, bo, "First"), second = addComment(post, ada, "Second", { replyTo: first.id });
  server.account = ada.account;
  return { ada, bo, post, first, second, page: await show(post.id) };
}
const rows = (page: Element) => [...page.querySelectorAll('ul[aria-label="Comments"] > li')];
const talk = (page: Element) => rows(page).map((row) => row.querySelector(".whitespace-pre-wrap")?.textContent ?? "-");
const words = (page: Element) => page.querySelector("textarea")!;
const form = (page: Element, name = "Write a comment") => page.querySelector(`form[aria-label="${name}"]`)!;
const commands = () => feed.sent.map((one) => one.command);
const labelled = (page: Element, label: string) => page.querySelector(`button[aria-label^="${label}"]`)!;
const block = (memberId: string) => given.blocks.get(memberId) as BlockButtonProps;

describe("reading a post", () => {
  it("shows the whole post and its comments, oldest first, with who answers whom", async () => {
    const { page, post, first, bo } = await open();
    expect(page.querySelector("article")!.textContent).toContain("A cold morning");
    expect(talk(page)).toEqual(["First", "Second"]);
    expect(rows(page)[1].textContent).toContain("Replying to Bo");
    // Both buttons of Safety, for what somebody else wrote and never for one's own.
    expect([...page.querySelectorAll("[data-report]")].map((one) => one.getAttribute("data-report"))).toEqual([`post ${post.id}`, `comment ${first.id}`]);
    expect([...page.querySelectorAll("[data-block]")].map((one) => one.getAttribute("data-block"))).toEqual([bo.memberId, bo.memberId]);
    expect(page.querySelector('[aria-label="Your post"]')).toBeNull();
  });
  it("gives a visitor a post that is for everyone, with its comments, and nothing to do there but sign in", async () => {
    const bo = named(await member("bo_example", "Bo"), "Bo"), post = addPost(bo, "A cold morning", { audience: "everyone" });
    addComment(post, bo, "First", { replyTo: addComment(post, bo, "Gone", { state: "gone" }).id });
    const page = await show(post.id);
    expect(page.querySelector("article")!.textContent).toContain("A cold morning");
    expect(talk(page)).toEqual(["-", "First"]);
    expect(rows(page)[1].textContent).toContain("Replying to a comment that isn't shown");
    expect(page.querySelectorAll("button, form, [data-report], [data-block]")).toHaveLength(0);
    expect([...page.querySelectorAll("a")].at(-1)?.getAttribute("href")).toBe(`/login?next=${encodeURIComponent(`/pilot/feed/post?id=${post.id}`)}`);
  });
  it.each([["SAFETY_NOT_OPEN", []], ["offline", ["Comments", "Try again"]]] as const)("shows a visitor the post when its comments answer %s", async (fate, shown) => {
    const post = addPost(named(await member("bo_example", "Bo"), "Bo"), "A cold morning", { audience: "everyone" });
    feed.nextRead = [undefined, fate];
    const page = await show(post.id);
    expect(visible(page)).toContain("A cold morning");
    expect([...page.querySelectorAll("h2#feed-comments, button")].map((one) => one.textContent)).toEqual(shown);
  });
  it("says to a visitor that it can't find a post for members, beside the way in, and asks for no comments", async () => {
    const post = addPost(named(await member("bo_example", "Bo"), "Bo"), "For members");
    const page = await show(post.id);
    expect(visible(page)).toContain("We can't find that post");
    expect(visible(page)).toContain("You're signed out");
    expect(visible(page)).not.toContain("For members");
    expect(feed.reads).toEqual(["post"]);
  });
  it.each([["closed", 0], ["age", 1]] as const)("shows a visitor no post and no comments while the answer is %s", async (visitors, leaves) => {
    feed.visitors = visitors;
    const post = addPost(named(await member("bo_example", "Bo"), "Bo"), "A cold morning", { audience: "everyone" });
    history.replaceState(null, "", `/pilot/feed/post?id=${post.id}`);
    const page = await show(post.id);
    expect(away.replace).toHaveBeenCalledTimes(leaves);
    expect(visible(page)).not.toContain("A cold morning");
    expect(visible(page)).toContain("You're signed out");
    expect(feed.reads).toEqual(["post"]);
  });
  it("takes a visitor's post away when it is open to everyone no more", async () => {
    const post = addPost(named(await member("bo_example", "Bo"), "Bo"), "A cold morning", { audience: "everyone" });
    const page = await show(post.id);
    post.audience = "members";
    await backToTab();
    expect(visible(page)).not.toContain("A cold morning");
    expect(visible(page)).toContain("We can't find that post");
  });
  it("shows every wine of the post, in the writer's order", async () => {
    const wines = ["Uno", "Dos", "Tres", "Cuatro"].map((name) => ({ wineId: uuid(), editionId: null, producer: "Clos Exemple", name, vintage: null, style: null }));
    const ada = named(await member("ada", "Ada"), "Ada"), post = addPost(ada, null, { wines });
    server.account = ada.account;
    const page = await show(post.id);
    expect([...page.querySelectorAll("article ol a")].map((one) => one.getAttribute("href"))).toEqual(wines.map(({ wineId }) => `/pilot/wines?id=${wineId}`));
    expect(visible(page)).not.toContain("isn't here any more");
  });
  it.each([["no id", undefined], ["a broken id", "post-1"], ["two ids", [uuid(), uuid()]]])("answers %s without asking the server", async (_what, id) => {
    const page = await show(id);
    expect(visible(page)).toContain("We can't find that post");
    expect(feed.reads).toEqual([]);
  });
  it("says the same of a post that isn't there, once", async () => {
    server.account = (await member("ada", "Ada")).account;
    const page = await show(uuid());
    expect(visible(page).split("We can't find that post")).toHaveLength(2);
    expect(page.querySelector("form")).toBeNull();
  });
  it("keeps the talk below a deleted post, and takes no more of it", async () => {
    const { page, post } = await open();
    post.deleted = true;
    await backToTab();
    expect(visible(page)).toContain("This post was deleted. The comments below it stay.");
    expect(visible(page)).not.toContain("A cold morning");
    expect(talk(page)).toEqual(["First", "Second"]);
    expect(page.querySelector("form")).toBeNull();
    expect(button(page, "Reply")).toBeUndefined();
  });
  it("keeps the place of a comment that isn't shown any more", async () => {
    const { page, first } = await open();
    first.state = "gone";
    await backToTab();
    expect(rows(page)[0].textContent).toBe("This comment isn't shown.");
    expect(rows(page)[1].textContent).toContain("Replying to a comment that isn't shown");
    expect(visible(page)).not.toContain("First");
  });
  it("takes a post away that is closed to the reader now, with all its comments", async () => {
    const { page } = await open();
    feed.posts = []; feed.comments = [];
    await backToTab();
    expect(visible(page)).toContain("We can't find that post");
    expect(visible(page)).not.toMatch(/A cold morning|First|Second/u);
  });
  it("takes the comments away when only their answer says so yet", async () => {
    const { page } = await open();
    feed.nextRead = [undefined, "FEED_NOT_FOUND"];
    await backToTab();
    expect(feed.reads.slice(-2)).toEqual(["post", "comments"]);
    expect(visible(page)).toContain("We can't find that post");
    expect(visible(page)).not.toMatch(/A cold morning|First|Second/u);
  });
  it("opens later comments, and says so to who writes one before that", async () => {
    const { page, post, bo } = await open();
    feed.page = 2;
    addComment(post, bo, "Third");
    await backToTab();
    expect(talk(page)).toEqual(["First", "Second"]);
    await type(words(page), "Fourth"); await submit(form(page));
    expect(said(page)).toEqual(["Your comment is saved. It is at the end, after the later comments."]);
    await click(button(page, "Show later comments"));
    expect(talk(page)).toEqual(["First", "Second", "Third", "Fourth"]);
  });
  it("shows nothing new behind an open sheet, and the newest once it is closed", async () => {
    const { page, first } = await open();
    const sheet = document.createElement("dialog");
    rows(page)[0].append(sheet); sheet.setAttribute("open", "");
    first.text = "Changed";
    await backToTab();
    expect(talk(page)[0]).toBe("First");
    await act(async () => { sheet.removeAttribute("open"); sheet.dispatchEvent(new Event("close")); });
    expect(talk(page)[0]).toBe("Changed");
  });
  it("takes a closed post away at once, also behind an open sheet", async () => {
    const { page } = await open(), sheet = document.createElement("dialog");
    rows(page)[0].append(sheet); sheet.setAttribute("open", "");
    feed.posts = []; feed.comments = [];
    await backToTab();
    expect(visible(page)).not.toMatch(/A cold morning|First|Second/u);
  });
  it("leaves out an answer from before a block that was made while the sheet was open", async () => {
    const { page, bo } = await open({ mine: true }), sheet = document.createElement("dialog"), wait = later();
    rows(page)[1].append(sheet); sheet.setAttribute("open", "");
    await backToTab();
    feed.nextRead = [wait.wait, wait.wait];
    // In the same moment, as the sheet does it when it is closed with a key.
    await act(async () => { block(bo.memberId).onBlocked!(); sheet.removeAttribute("open"); sheet.dispatchEvent(new Event("close")); });
    expect(talk(page)).toEqual(["Second"]);
    await wait.release();
  });
});

describe("writing a comment", () => {
  it("says first that a comment below a page's post for followers tells that somebody follows", async () => {
    const { bo, page: usual } = await open(), TELLS = "Your name on a comment tells them that you are one of them.";
    expect(form(usual).textContent).toContain("Nobody can read your comment who can't read the post.");
    for (const [audience, byPage, tells] of [["followers", true, true], ["members", true, false], ["followers", false, false]] as const) {
      const clos = { pageId: uuid(), name: "Clos Exemple" }, post = addPost(bo, "We start picking", { audience, page: byPage ? clos : null });
      feed.follows.set(clos.pageId, clos.name);
      expect(form(await show(post.id)).textContent!.includes(TELLS)).toBe(tells);
    }
  });
  it("sends it, empties the field and shows it", async () => {
    const { page, post } = await open();
    await type(words(page), " Third "); await submit(form(page));
    expect(commands()).toEqual([{ kind: "add_comment", postId: post.id, replyTo: null, text: "Third" }]);
    expect(talk(page)).toEqual(["First", "Second", "Third"]);
    expect(words(page).value).toBe("");
    expect(said(page)).toEqual(["Your comment is saved."]);
  });
  it("answers one comment, or decides against it", async () => {
    const { page, first } = await open();
    await click(labelled(page, "Reply to Bo"));
    expect(document.activeElement).toBe(words(page));
    expect(form(page).textContent).toContain("Replying to Bo");
    await click(button(page, "Cancel reply"));
    expect(form(page).textContent).not.toContain("Replying to");
    await click(labelled(page, "Reply to Bo"));
    await type(words(page), "Yes"); await submit(form(page));
    expect(commands()).toMatchObject([{ replyTo: first.id }]);
    expect(form(page).textContent).not.toContain("Replying to");
  });
  it("sends nothing empty", async () => {
    const { page } = await open();
    await type(words(page), " \n "); await submit(form(page));
    expect(said(page)).toEqual(["Write something first."]);
    expect(feed.sent).toEqual([]);
  });
  it("keeps the words and the comment it answers after a lost answer, and never saves it twice", async () => {
    const { page, first } = await open();
    await click(labelled(page, "Reply to Bo")); await type(words(page), "Yes");
    feed.next = ["lost"];
    await submit(form(page));
    expect(words(page).readOnly).toBe(true);
    await click(button(page, "Try again"));
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(1);
    expect(commands()[1]).toMatchObject({ replyTo: first.id, text: "Yes" });
    expect(talk(page)).toEqual(["First", "Second", "Yes"]);
  });
  it.each([["right away", false, []], ["after choosing to change it", true, []], ["when the delete had no answer either", false, ["lost"]]] as const)(
    "sends the same words as a new comment once the writer deleted what was saved without an answer, %s", async (_when, changes, fate) => {
      const { page } = await open();
      await type(words(page), "Third");
      feed.next = ["lost"];
      await submit(form(page));
      if (changes) await click(button(page, "Change it"));
      await backToTab();
      expect(talk(page)).toEqual(["First", "Second", "Third"]);
      feed.next = [...fate];
      await click([...page.querySelectorAll('button[aria-label^="Delete your comment"]')].at(-1)!); await click(button(page, "Delete it"));
      expect(talk(page)).toEqual(["First", "Second"]);
      if (changes) await submit(form(page)); else await click(button(page, "Try again"));
      expect(talk(page)).toEqual(["First", "Second", "Third"]);
      expect(said(page)).toContain("Your comment is saved.");
      expect(words(page).value).toBe("");
    });
  it("says only what became of the new one when that is refused", async () => {
    const { page } = await open();
    await type(words(page), "Third");
    feed.next = ["lost"];
    await submit(form(page));
    await backToTab();
    await click([...page.querySelectorAll('button[aria-label^="Delete your comment"]')].at(-1)!); await click(button(page, "Delete it"));
    const replay = feed.answers.size;
    feed.next = [Promise.resolve(), "SAFETY_SLOW_DOWN"];
    await click(button(page, "Try again"));
    expect(feed.answers.size).toBe(replay);
    expect(visible(page)).not.toContain("what you sent before that");
    expect([words(page).value, words(page).readOnly]).toEqual(["Third", false]);
  });
  it("doesn't take a comment for deleted that may be on a later page, when the delete had no answer", async () => {
    const { page, post, bo } = await open();
    await type(words(page), "Third");
    feed.next = ["lost"];
    await submit(form(page));
    await backToTab();
    feed.next = ["offline"];
    await click([...page.querySelectorAll('button[aria-label^="Delete your comment"]')].at(-1)!); await click(button(page, "Delete it"));
    addComment(post, bo, "Earlier"); feed.comments.unshift(feed.comments.pop()!); feed.page = 3;
    await backToTab();
    expect(talk(page)).toEqual(["Earlier", "First", "Second"]);
    await click(button(page, "Try again"));
    expect(feed.comments.filter((one) => one.text === "Third")).toHaveLength(1);
  });
  it("leaves nothing unknown about the first try when somebody else is signed in at the second", async () => {
    const { page } = await open();
    await type(words(page), "Third");
    feed.next = ["lost"];
    await submit(form(page));
    await backToTab();
    await click([...page.querySelectorAll('button[aria-label^="Delete your comment"]')].at(-1)!); await click(button(page, "Delete it"));
    feed.next = [Promise.resolve(), "ACCOUNT_CHANGED"];
    await click(button(page, "Try again"));
    expect(commands().filter((one) => one.kind === "add_comment")).toHaveLength(3);
    expect(visible(page)).toContain("Someone else is signed in on this device now.");
    expect(visible(page)).not.toContain("what you sent before that");
  });
  it("sends it as a new one too when the writer deleted it in another tab before", async () => {
    const { page } = await open();
    await type(words(page), "Third");
    feed.next = ["lost"];
    await submit(form(page));
    await backToTab();
    feed.comments.pop(); feed.next = ["FEED_NOT_FOUND"];
    await click([...page.querySelectorAll('button[aria-label^="Delete your comment"]')].at(-1)!); await click(button(page, "Delete it"));
    await click(button(page, "Try again"));
    expect(talk(page)).toEqual(["First", "Second", "Third"]);
  });
  it("saves a comment without an answer only once when the writer deletes an older one with the same words", async () => {
    const { page } = await open();
    await type(words(page), "Second");
    feed.next = ["lost"];
    await submit(form(page));
    await click(labelled(page, "Delete your comment")); await click(button(page, "Delete it"));
    await click(button(page, "Try again"));
    expect(talk(page)).toEqual(["First", "Second"]);
    expect(commands().filter((one) => one.kind === "add_comment")).toHaveLength(2);
  });
  it("doesn't answer a comment that is gone, and says so", async () => {
    const { page, first } = await open();
    await click(labelled(page, "Reply to Bo")); await type(words(page), "Yes");
    first.state = "gone";
    await backToTab();
    expect(form(page).textContent).toContain("The comment you were replying to isn't shown any more. This will be a comment of its own.");
    await submit(form(page));
    expect(commands()).toMatchObject([{ replyTo: null, text: "Yes" }]);
  });
  it("lets nobody choose another comment while the last answer is unknown", async () => {
    const { page } = await open();
    await type(words(page), "Yes");
    feed.next = ["lost"];
    await submit(form(page));
    expect(labelled(page, "Reply to Bo")).toHaveProperty("disabled", true);
    await click(button(page, "Change it"));
    expect(labelled(page, "Reply to Bo")).toHaveProperty("disabled", false);
  });
  it("still sends the same reply when the post was closed for a while after a lost answer", async () => {
    const { page, post, first } = await open();
    await click(labelled(page, "Reply to Bo")); await type(words(page), "Yes");
    feed.next = ["lost"];
    await submit(form(page));
    const all = { posts: feed.posts, comments: feed.comments };
    Object.assign(feed, { posts: [], comments: [] });
    await backToTab();
    expect(visible(page)).toContain("You can't comment here any more.");
    Object.assign(feed, all);
    await backToTab();
    await click(button(page, "Try again"));
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(1);
    expect(feed.comments.filter((one) => one.postId === post.id && one.text === "Yes")).toMatchObject([{ replyTo: first.id }]);
  });
  it("gives the words back when the post is deleted under them", async () => {
    const { page, post } = await open();
    await type(words(page), "Half a sentence");
    post.deleted = true;
    await backToTab();
    expect([words(page).value, words(page).readOnly]).toEqual(["Half a sentence", true]);
    await click(button(page, "Remove them"));
    expect(words(page)).toBeNull();
  });
  it("takes the post away when it was closed to the writer meanwhile", async () => {
    const { page, post } = await open();
    await type(words(page), "Yes");
    feed.posts = feed.posts.filter((one) => one !== post); feed.comments = [];
    await submit(form(page));
    expect(visible(page)).toContain("We can't find that post");
    expect(visible(page)).not.toContain("A cold morning");
  });
});

describe("what a writer takes back", () => {
  it("deletes a comment only after a second yes", async () => {
    const { page, second } = await open();
    await click(labelled(page, "Delete your comment"));
    expect(feed.sent).toEqual([]);
    expect(document.activeElement!.textContent).toContain("can't be undone");
    await click(button(page, "Keep it"));
    expect(document.activeElement).toBe(labelled(page, "Delete your comment"));
    await click(labelled(page, "Delete your comment"));
    await click(button(page, "Delete it"));
    expect(commands()).toEqual([{ kind: "delete_comment", commentId: second.id }]);
    expect(talk(page)).toEqual(["First"]);
    expect(said(page)).toEqual(["Your comment is deleted."]);
  });
  it("says why a comment is still there, and tries the same again", async () => {
    const { page } = await open();
    await click(labelled(page, "Delete your comment"));
    feed.next = ["offline"];
    await click(button(page, "Delete it"));
    expect(said(page)[0]).toContain("we don't know if this was saved");
    await click(button(page, "Delete it"));
    expect(new Set(feed.sent.map((one) => one.operationKey)).size).toBe(1);
    expect(talk(page)).toEqual(["First"]);
  });
  it("deletes a post, says so once, and leaves what others wrote below it", async () => {
    const { page, post } = await open({ mine: true });
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(commands()).toEqual([{ kind: "delete_post", postId: post.id }]);
    expect(said(page)).toEqual(["Your post is deleted."]);
    expect(talk(page)).toEqual(["First", "Second"]);
  });
  it("shows what became of a delete without an answer", async () => {
    const { page } = await open({ mine: true });
    feed.next = ["lost", "lost"];
    await click(labelled(page, "Delete your comment")); await click(button(page, "Delete it"));
    expect(talk(page)).toEqual(["First"]);
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(visible(page)).toContain("This post was deleted.");
    expect(visible(page)).not.toContain("A cold morning");
  });
  it("offers a manager only to delete what a colleague wrote for the page", async () => {
    const ada = named(await member("ada", "Ada"), "Ada"), post = addPost(ada, "We start picking", { audience: "everyone", page: { pageId: uuid(), name: "Clos Exemple" }, canChange: false });
    server.account = ada.account;
    const page = await show(post.id);
    expect(page.querySelector('[aria-label="This post"]')!.querySelectorAll("button, input")).toHaveLength(1);
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(said(page)).toContain("The post is deleted.");
  });
  it("leaves nothing unknown once the page says that the post is deleted", async () => {
    const { page } = await open({ mine: true });
    feed.next = ["lost"];
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(visible(page)).toContain("This post was deleted.");
    server.account = null;
    await sessionChanged();
    expect(visible(page)).toContain("Sign in to comment, and to read what is shared with members.");
    expect(visible(page)).not.toContain("before we knew");
  });
  it("takes what was deleted off the screen when nothing can be read then", async () => {
    const { page } = await open({ mine: true });
    feed.nextRead = ["offline", "offline"];
    await click(labelled(page, "Delete your comment")); await click(button(page, "Delete it"));
    expect(talk(page)).toEqual(["First"]);
    feed.nextRead = ["offline", "offline"];
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(visible(page)).not.toContain("A cold morning");
  });
  it("doesn't tell who deleted a post without comments that it can't be found", async () => {
    const { page } = await open({ mine: true });
    feed.comments = [];
    await click(labelled(page, "Delete this post")); await click(button(page, "Delete it"));
    expect(said(page)).toEqual(["Your post is deleted."]);
    expect(visible(page)).not.toContain("We can't find that post");
    expect(visible(page)).not.toContain("A cold morning");
  });
});

describe("showing a post to fewer people", () => {
  const levels = (page: Element) => [...form(page, "Show it to fewer people").querySelectorAll("input")].map((one) => one.value);
  it("offers only narrower choices, and saves the one that is chosen", async () => {
    const { page, post } = await open({ mine: true });
    expect(levels(page)).toEqual(["followers", "only_me"]);
    await submit(form(page, "Show it to fewer people"));
    expect(said(page)).toEqual(["Choose who can still read it."]);
    await click(page.querySelector('input[value="followers"]')!);
    await submit(form(page, "Show it to fewer people"));
    expect(commands()).toEqual([{ kind: "change_audience", postId: post.id, expectedVersion: 1, audience: "followers" }]);
    expect(page.querySelector("article")!.textContent).toContain("Shared with followers.");
    expect(levels(page)).toEqual(["only_me"]);
  });
  it("offers for a page's post only what such a post can have", async () => {
    const ada = named(await member("ada", "Ada"), "Ada"), page = { pageId: uuid(), name: "Clos Exemple" };
    server.account = ada.account;
    const post = addPost(ada, "We start picking", { audience: "everyone", page }), part = await show(post.id);
    expect(levels(part)).toEqual(["members", "followers"]);
    expect(form(part, "Show it to fewer people").textContent).toContain("People who follow this producer");
    await click(part.querySelector('input[value="followers"]')!);
    await submit(form(part, "Show it to fewer people"));
    expect(commands()).toEqual([{ kind: "change_audience", postId: post.id, expectedVersion: 1, audience: "followers" }]);
    expect(part.querySelector("article")!.textContent).toContain("Shared with followers.");
    // Nobody can make it smaller than that.
    expect(part.querySelector('form[aria-label="Show it to fewer people"]')).toBeNull();
  });
  it("says who can read it once that is known after a lost answer", async () => {
    const { page } = await open({ mine: true });
    await click(page.querySelector('input[value="followers"]')!);
    feed.next = ["lost"];
    await submit(form(page, "Show it to fewer people"));
    expect(said(page)).toEqual(["Shared with followers now."]);
    expect(document.activeElement!.textContent).toContain("Shared with followers now.");
    await submit(form(page, "Show it to fewer people"));
    expect(said(page)).toEqual(["Choose who can still read it."]);
    await click(page.querySelector('input[value="only_me"]')!);
    feed.next = ["SAFETY_SLOW_DOWN"];
    await submit(form(page, "Show it to fewer people"));
    expect(said(page)[0]).not.toContain("We still don't know");
  });
  it("reads the post again when it was changed elsewhere, and can go on from there", async () => {
    const { page, post } = await open({ mine: true });
    await click(page.querySelector('input[value="only_me"]')!);
    Object.assign(post, { version: 2, audience: "followers" });
    await submit(form(page, "Show it to fewer people"));
    expect(said(page)).toHaveLength(1);
    expect(page.querySelector("article")!.textContent).toContain("Shared with followers.");
    await submit(form(page, "Show it to fewer people"));
    expect(commands().at(-1)).toMatchObject({ expectedVersion: 2, audience: "only_me" });
    expect(post.audience).toBe("only_me");
  });
});

describe("somebody the reader doesn't want to see", () => {
  it.each(["onBlocked", "onMuted", "onUnsure"] as const)("takes their comments away at once, also when nothing can be read then: %s", async (name) => {
    const { page, bo } = await open({ mine: true });
    feed.nextRead = ["offline", "offline"];
    await act(async () => { block(bo.memberId)[name]!(); });
    expect(talk(page)).toEqual(["Second"]);
  });
  it.each([["onBlocked", false], ["onUnsure", false], ["onMuted", true]] as const)("takes their post away too, but not for a mute: %s", async (name, stays) => {
    const { page, bo } = await open();
    feed.nextRead = ["offline", "offline"];
    await act(async () => { block(bo.memberId)[name]!(); });
    expect(visible(page).includes("A cold morning")).toBe(stays);
    expect(visible(page)).not.toContain("First");
  });
  it.each(["onBlocked", "onMuted"] as const)("reads all of it again after a block or a mute: %s", async (name) => {
    const { page, first, bo } = await open({ mine: true });
    first.state = "gone";
    await act(async () => { block(bo.memberId)[name]!(); });
    expect(rows(page)[0].textContent).toBe("This comment isn't shown.");
  });
  it("takes the post of a blocked author away, and says why", async () => {
    const { page } = await open(), about = [...page.querySelectorAll("[data-block]")][0].getAttribute("data-block")!;
    // The comment's button was drawn last, so the post's own is asked for alone.
    feed.comments = []; await backToTab();
    feed.posts = [];
    await act(async () => { block(about).onBlocked!(); });
    expect(said(page)[0]).toBe("You don't see each other's posts and comments any more.");
    expect(visible(page)).not.toContain("A cold morning");
  });
});

describe("who is here", () => {
  it("shows nothing that was read for the person before", async () => {
    const { page, bo } = await open({ mine: true }), wait = later();
    await type(words(page), "Half a sentence");
    server.onRead = async (reply) => { await wait.wait; return reply(); };
    server.account = bo.account;
    await sessionChanged();
    expect(visible(page)).not.toContain("Half a sentence");
    await wait.release();
    expect(words(page).value).toBe("");
    expect(page.querySelector('[aria-label="Your post"]')).toBeNull();
  });
  it("sends nothing for somebody else who signed in in another tab", async () => {
    const { page, bo } = await open();
    await type(words(page), "Yes");
    server.account = bo.account;
    await submit(form(page));
    expect(feed.comments).toHaveLength(2);
    expect(words(page).value).toBe("");
  });
});
