import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { act, createElement, useInsertionEffect, useState, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Post } from "@/domains/pilot/feed/port";
import { cleanup, click, mount } from "@/test/render";
import { backToTab, button, later, member, server, visible } from "../people/people.test-helper";
import { producerHref } from "../producers/producer-words";
import { wineAddress } from "../wines/wines-api";
import { addComment, addPost, feed, installFeedServer, named, type, uuid } from "./feed.test-helper";
import FeedPage from "./page";
import { PagePosts } from "./page-posts";
import { PersonPanel } from "./person-panel";
import { PersonPosts } from "./person-posts";
import PostPage from "./post/page";
import { postPage } from "./post-card";
import { WinePanel } from "./wine-panel";

vi.mock("next/link", () => ({ default: ({ children, ...props }: Record<string, unknown>) => createElement("a", props, children as ReactNode) }));
const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", async (original) => ({ ...await original<object>(), useRouter: () => router }));
vi.mock("../media/photo-picker", () => ({ PhotoPicker: () => null }));
vi.mock("../safety/block-button", () => ({ BlockButton: () => null }));
vi.mock("../safety/report-button", () => ({ ReportButton: () => null }));

installFeedServer();
afterEach(async () => { await cleanup(); vi.unstubAllGlobals(); });

const WINE = uuid(), VINTAGE = uuid(), PAGE = uuid();
const cards = (page: Element) => page.querySelectorAll("article").length;
const has = (page: Element, name: string) => button(page, name) !== undefined;
/** What the router knows of a page. `kept` is what is there already when the browser gets to it, and nothing says that it is there now. */
function placeAt(address: string, kept?: object | null) {
  const { pathname, searchParams } = new URL(address, window.location.href);
  return { address, kept, pathname, searchParams };
}
let setPlace: (place: ReturnType<typeof placeAt>) => void;
/** As the router does it: a page is drawn with its address, and only then is the browser there. */
function Router({ start, children }: { start: ReturnType<typeof placeAt>; children?: ReactNode }) {
  const [place, set] = useState(start);
  useInsertionEffect(() => {
    setPlace = set;
    if (place.kept !== undefined) window.history.pushState(place.kept, "", place.address);
  }, [place]);
  return createElement(PathnameContext, { value: place.pathname }, createElement(SearchParamsContext, { value: place.searchParams }, children));
}
/** The reader follows a link to this page, which makes a new place in the history. */
async function goTo(address: string, element: ReactElement) { await cleanup(); return mount(createElement(Router, { start: placeAt(address, null) }, element)); }
const openFeed = (address = "/pilot/feed") => goTo(address, FeedPage());
/** They go on from there, and come back with the browser's Back or a reload: the page is made anew, and its place in the history is the same. */
async function comeBack(element: ReactElement) { await cleanup(); return mount(createElement(Router, { start: placeAt(window.location.href) }, element)); }
/** The page stays, and is at another place by now: a new one, or an older one where something is kept. */
const moveTo = (address: string, kept: object | null = null) => act(async () => setPlace(placeAt(address, kept)));
/** Seven posts by Bo for everyone, in pages of two, which Ada or a visitor reads. */
async function write(isVisitor = false) {
  const ada = named(await member("ada", "Ada"), "Ada"), bo = named(await member("bo_example", "Bo"), "Bo");
  const wines: Post["wines"] = [{ wineId: WINE, editionId: null, producer: "Clos Exemple", name: "Cuvée Modèle", vintage: null, style: null }];
  for (let n = 1; n <= 7; n += 1) addPost(bo, `Post ${n}`, { audience: "everyone", wines, page: null });
  feed.page = 2;
  server.account = isVisitor ? null : ada.account;
  return { ada, bo };
}
async function threeOpen(isVisitor = false, address?: string) {
  const who = await write(isVisitor), page = await openFeed(address);
  await click(button(page, "Show earlier posts"));
  await click(button(page, "Show earlier posts"));
  expect(cards(page)).toBe(6);
  return { ...who, page };
}

describe("the earlier posts after the browser's Back", () => {
  it.each([false, true])("are there again all at once, and the focus stays where it is (visitor: %s)", async (isVisitor) => {
    await threeOpen(isVisitor);
    const wait = later();
    feed.nextRead = [undefined, undefined, wait.wait];
    const page = await comeBack(FeedPage());
    expect(cards(page)).toBe(0);
    await wait.release();
    expect([cards(page), document.activeElement]).toEqual([6, document.body]);
    await click(button(page, "Show earlier posts"));
    expect([cards(page), has(page, "Show earlier posts")]).toEqual([7, false]);
    expect(cards(await comeBack(FeedPage()))).toBe(7);
  });
  it("are there again for a member whose link to the feed names their cellar", async () => {
    await threeOpen(false, `/pilot/feed?tenantId=${uuid()}`);
    expect(cards(await comeBack(FeedPage()))).toBe(6);
  });
  it("keep only their number with the page, beside what the router has there", async () => {
    await write();
    const page = await openFeed();
    window.history.replaceState({ router: "its own" }, "");
    await click(button(page, "Show earlier posts"));
    expect(window.history.state).toEqual({ router: "its own", postsPages: 2 });
  });
  it("are closed for who opens the page anew", async () => {
    await threeOpen();
    feed.reads = [];
    expect([cards(await openFeed()), feed.reads]).toEqual([2, ["latest"]]);
  });
  it("write nothing with another page that the browser is at by then", async () => {
    const { page } = await threeOpen(), wait = later();
    feed.nextRead = [wait.wait];
    await click(button(page, "Show earlier posts"));
    window.history.pushState({ router: "another page" }, "", "/pilot/story");
    await wait.release();
    expect(window.history.state).toEqual({ router: "another page" });
  });
  it("are still known after a read that failed on the way", async () => {
    await threeOpen();
    feed.nextRead = [undefined, "offline"];
    const page = await comeBack(FeedPage());
    expect([cards(page), has(page, "Try again"), window.history.state]).toEqual([0, true, { postsPages: 3 }]);
    await click(button(page, "Try again"));
    expect([cards(page), has(page, "Try again")]).toEqual([6, false]);
  });
  it("are all there when a newer read takes over while they are on their way", async () => {
    await threeOpen();
    const first = later();
    feed.nextRead = [undefined, undefined, first.wait];
    const page = await comeBack(FeedPage());
    await backToTab();
    expect(cards(page)).toBe(6);
    await first.release();
    expect([cards(page), window.history.state]).toEqual([6, { postsPages: 3 }]);
  });
  it("are there again when they came only with a second try", async () => {
    await write();
    const page = await openFeed();
    feed.nextRead = ["offline"];
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toBe(2);
    await click(button(page, "Try again"));
    expect([cards(page), cards(await comeBack(FeedPage()))]).toEqual([4, 4]);
  });
  it("are as many as at the older place that the reader jumps back to, when the page stays", async () => {
    await write();
    const page = await openFeed();
    await click(button(page, "Show earlier posts"));
    expect(cards(page)).toBe(4);
    await moveTo(`/pilot/feed?tenantId=${uuid()}`, { postsPages: 3 });
    expect([cards(page), window.history.state]).toEqual([6, { postsPages: 3 }]);
  });
  it("say nothing of how far the posts by whom one follows were open, because Back brings everything", async () => {
    const { bo } = await write(), page = await openFeed();
    feed.follows.set(bo.memberId, null);
    await click(button(page, "What you follow"));
    await click(button(page, "Show earlier posts"));
    expect([feed.reads.slice(-2), cards(page), window.history.state]).toEqual([["following", "following"], 4, null]);
    expect([cards(await comeBack(FeedPage())), feed.reads.at(-1)]).toEqual([2, "latest"]);
  });
  it.each([false, true])("say nothing of how far the posts of some years were open, and are there when all are shown again (visitor: %s)", async (isVisitor) => {
    await write(isVisitor);
    feed.posts = feed.posts.map((post) => ({ ...post, wines: [{ ...post.wines[0], editionId: VINTAGE, vintage: 2000 }] }));
    const page = await openFeed();
    await click(button(page, "Show earlier posts"));
    await type(page.querySelector('details input[inputmode="numeric"]')!, "2000");
    await click(button(page, "Show posts"));
    expect(cards(page)).toBe(2);
    await click(button(page, "Show earlier posts"));
    await click(button(page, "Show earlier posts"));
    expect([cards(page), window.history.state]).toEqual([6, { postsPages: 2 }]);
    await click(button(page, "Show all posts"));
    expect([cards(page), cards(await comeBack(FeedPage()))]).toEqual([4, 4]);
  });
  it("are as many as there still are", async () => {
    await threeOpen();
    feed.posts = feed.posts.slice(0, 2);
    expect([cards(await comeBack(FeedPage())), window.history.state]).toEqual([2, { postsPages: 1 }]);
  });
  it("leave nothing on the page when the answer on the way is that nobody may read them any more", async () => {
    await threeOpen(true);
    feed.nextRead = [undefined, "SAFETY_NOT_OPEN"];
    const page = await comeBack(FeedPage());
    expect([cards(page), visible(page).includes("Sign in to")]).toEqual([0, true]);
  });
});

describe("a list below something else after the browser's Back", () => {
  const parts = {
    "a wine": { at: () => wineAddress({ wineId: WINE, editionId: null }), draw: () => createElement(WinePanel, { wineId: WINE, editionId: null, accountId: server.account }) },
    "a vintage": { at: () => wineAddress({ wineId: WINE, editionId: VINTAGE }), draw: () => createElement(WinePanel, { wineId: WINE, editionId: VINTAGE, accountId: server.account }) },
    "a person": { at: (memberId: string) => `/pilot/people?id=${memberId}`, draw: (memberId: string) => createElement(PersonPanel, { memberId, accountId: server.account, isMe: false }) },
    "a producer": { at: () => producerHref(PAGE), draw: () => createElement(PagePosts, { pageId: PAGE, name: "Clos Exemple", mayWrite: false, accountId: server.account, cleared: 0, onChanged: () => {} }) },
  };
  it.each(Object.keys(parts) as (keyof typeof parts)[])("shows as many posts about %s as before", async (about) => {
    const { bo } = await write(), at = parts[about].at(bo.memberId), element = () => parts[about].draw(bo.memberId);
    feed.page = 5;
    if (about === "a vintage") feed.posts = feed.posts.map((post) => ({ ...post, wines: [{ ...post.wines[0], editionId: VINTAGE }] }));
    if (about === "a producer") feed.posts = feed.posts.map((post) => ({ ...post, page: { pageId: PAGE, name: "Clos Exemple" } }));
    const page = await goTo(at, element());
    expect(cards(page)).toBe(3);
    await click(button(page, "Show more posts"));
    expect(cards(page)).toBe(5);
    const again = await comeBack(element());
    expect(cards(again)).toBe(5);
    await click(button(again, "Show more posts"));
    expect(cards(again)).toBe(7);
    expect(cards(await comeBack(element()))).toBe(7);
    expect(cards(await goTo(at, element()))).toBe(3);
  });
  it("knows how far it is open at the next address too, when the page stays", async () => {
    await write();
    feed.page = 5;
    const { at, draw } = parts["a wine"], page = await goTo(`${at()}&check=yes`, draw());
    await click(button(page, "Show more posts"));
    await click(button(page, "Show more posts"));
    await moveTo(at());
    expect([cards(page), window.history.state]).toEqual([7, { postsPages: 2, postsWholePages: 2 }]);
    expect(cards(await comeBack(draw()))).toBe(7);
  });
  it("opens as far as at the older place that the reader jumps back to, when the page stays", async () => {
    await write();
    feed.page = 5;
    const { at, draw } = parts["a wine"], page = await goTo(at(), draw());
    expect(cards(page)).toBe(3);
    await moveTo(`${at()}&check=yes`, { postsPages: 2, postsWholePages: 2 });
    expect(cards(page)).toBe(7);
  });
  it("still knows how far it is open when the router has dropped that on the way", async () => {
    await write();
    feed.page = 5;
    const { at, draw } = parts["a wine"], page = await goTo(at(), draw());
    await click(button(page, "Show more posts"));
    // A link to the page where they are: the router writes only its own part there, and the page stays.
    window.history.replaceState({ router: "its own" }, "");
    await click(button(page, "Show more posts"));
    expect([cards(page), cards(await comeBack(draw()))]).toEqual([7, 7]);
  });
  it("shows as many comments below a post as before, to a member and to a visitor", async () => {
    const { bo } = await write(), post = feed.posts[0];
    for (let n = 1; n <= 5; n += 1) addComment(post, bo, `Comment ${n}`);
    const show = async () => PostPage({ searchParams: Promise.resolve({ id: post.id }) });
    const comments = (page: Element) => page.querySelectorAll('ul[aria-label="Comments"] > li').length;
    const page = await goTo(postPage(post.id), await show());
    await click(button(page, "Show later comments"));
    expect([comments(page), comments(await comeBack(await show()))]).toEqual([4, 4]);
    server.account = null;
    expect(comments(await comeBack(await show()))).toBe(4);
  });
  it("keeps nothing at a moderator's desk", async () => {
    const { bo } = await write(), page = await goTo(`/pilot/safety/desk?person=${bo.memberId}`, createElement(PersonPosts, { memberId: bo.memberId, accountId: server.account, isForDesk: true }));
    await click(button(page, "Show more posts"));
    await act(async () => {});
    expect([cards(page), window.history.state]).toEqual([4, null]);
  });
});
